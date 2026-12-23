import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { CONSOLE_MISS_SENT_KEY, reportConsoleMiss } from '../entrypoints/background/consoleMiss'
import { consoleMissHandler } from '../entrypoints/background/message/consoleMiss.message'
import { INSTALL_KEY } from '../entrypoints/background/identity'
import type { InstallRecord } from '../entrypoints/background/identity'
import {
  browserLabel,
  buildConsoleMissBody,
  CONSOLE_MISS_ENDPOINT,
  CONSOLE_MISS_POINTS,
  labelShape,
  shapeOf,
  shapeOfText,
} from '../utils/consoleMiss'

// This is a regression test. It asserts what the console change detection (2026-12-21, docs/console-change-alerts.md)
// sends to our server as the correct behavior: the fields it carries (the contract of the server's `reportConsoleMiss`:
// any other field gets the whole report rejected), Firefox's consent for technical data, and once per day for the same
// (point, version).

const INSTALL: InstallRecord = {
  id: '00000000-0000-4000-8000-0000000000a0',
  origin: 'install',
  installedAt: '2026-09-19T12:39:23.000Z',
  cohortWeek: '2026-W38',
  firstVersion: '1.4.6.2',
  createdAt: 1,
  lastEmail: 'console-account@example.com',
  reportedOrders: [],
}

const NOW = Date.parse('2026-12-21T05:00:00Z')
const SERVER_KEYS = ['point', 'version', 'browser', 'lang', 'edition', 'shape', 'dev']

type FetchCall = { url: string; init: RequestInit }

function stubFetch(status = 204): FetchCall[] {
  const calls: FetchCall[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return new Response(status === 204 ? null : '{}', { status })
    }),
  )

  return calls
}

function missCalls(calls: FetchCall[]): FetchCall[] {
  return calls.filter((call) => call.url === CONSOLE_MISS_ENDPOINT)
}

function bodyOf(call: FetchCall | undefined): Record<string, unknown> {
  return JSON.parse(String(call?.init.body))
}

function denyTechnicalData() {
  vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(false as never)
}

beforeEach(async () => {
  vi.stubEnv('BROWSER', 'chrome')
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36' })
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '2.0.8' } as any)
  vi.spyOn(fakeBrowser.runtime, 'getPlatformInfo').mockResolvedValue({ os: 'mac', arch: 'arm' } as any)
  await fakeBrowser.storage.local.set({ [INSTALL_KEY]: INSTALL })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('point names', () => {
  it('have the shape of the server contract', () => {
    for (const point of CONSOLE_MISS_POINTS) {
      expect(point).toMatch(/^[a-z0-9_:.-]{3,64}$/)
    }
  })
})

describe('shape summary', () => {
  it('carries only the names of the top-level keys, not the values', () => {
    expect(shapeOf({ rows: [{ secret: 'v' }], meta: { token: 'x' } })).toBe('rows,meta')
    expect(shapeOf([{ document: { name: 'projects/p/x' }, readTime: 't' }])).toBe('[document,readTime]')
    expect(shapeOf([])).toBe('[empty]')
    expect(shapeOf('text')).toBe('string')
    expect(shapeOf(null)).toBe('null')
  })

  it('is not_json when the raw text is not JSON, and empty_text when it is empty', () => {
    expect(shapeOfText('{"a":1}')).toBe('a')
    expect(shapeOfText('<html>')).toBe('not_json')
    expect(shapeOfText('')).toBe('empty_text')
  })

  it('turns characters outside ASCII into ? and keeps up to 200 characters', () => {
    expect(shapeOf({ 결과: 1 })).toBe('??')
    expect(shapeOf({ ['k'.repeat(300)]: 1 })).toHaveLength(200)
  })

  it('turns the digits of a range label into #, so no row counts are carried', () => {
    expect(labelShape(' 1 – 50 of 120 ')).toBe('# ? # of #')
    expect(labelShape('1~3/3')).toBe('#~#/#')
  })
})

describe('browser', () => {
  it('name and major version', () => {
    expect(browserLabel('chrome', 'Mozilla/5.0 AppleWebKit/537.36 Chrome/159.0.7000.1 Safari/537.36')).toBe(
      'chrome 159',
    )
    expect(browserLabel('firefox', 'Mozilla/5.0 (Macintosh; rv:146.0) Gecko/20100101 Firefox/146.0')).toBe(
      'firefox 146',
    )
    expect(browserLabel('chrome', 'Mozilla/5.0 Gecko')).toBeUndefined()
  })
})

describe('body', () => {
  it('leaves out fields with a wrong shape', () => {
    expect(
      buildConsoleMissBody({
        point: 'runquery_unparsed',
        version: '2.0.8',
        lang: 'ko_KR',
        edition: 'mongo',
        shape: '',
        dev: false,
      }),
    ).toEqual({ point: 'runquery_unparsed', version: '2.0.8', dev: false })
  })
})

describe('reportConsoleMiss (background)', () => {
  it('sends the server only point, version, browser, language, database edition, shape and dev', async () => {
    const calls = stubFetch()

    await expect(
      reportConsoleMiss({ point: 'pipeline_rows_unparsed', shape: 'rows', lang: 'ko', edition: 'enterprise' }, NOW),
    ).resolves.toBe('sent')

    const sent = missCalls(calls)

    expect(sent).toHaveLength(1)
    expect(sent[0]?.init.method).toBe('POST')
    // This is a simple request that goes without a preflight.
    expect((sent[0]?.init.headers as Record<string, string> | undefined)?.['Content-Type']).toBe('text/plain')
    expect(bodyOf(sent[0])).toEqual({
      point: 'pipeline_rows_unparsed',
      version: '2.0.8',
      browser: 'chrome 159',
      lang: 'ko',
      edition: 'enterprise',
      shape: 'rows',
      dev: import.meta.env.DEV,
    })

    for (const key of Object.keys(bodyOf(sent[0]))) {
      expect(SERVER_KEYS).toContain(key)
    }

    // The install UUID and the email do not go to the server.
    expect(String(sent[0]?.init.body)).not.toContain(INSTALL.id)
    expect(String(sent[0]?.init.body)).not.toContain('example.com')
  })

  it('sends the same (point, version) once per UTC day and again the next day', async () => {
    const calls = stubFetch()

    await reportConsoleMiss({ point: 'runquery_unparsed' }, NOW)
    await expect(reportConsoleMiss({ point: 'runquery_unparsed' }, NOW + 60_000)).resolves.toBe('already_sent')
    await expect(reportConsoleMiss({ point: 'doclist_unparsed' }, NOW + 60_000)).resolves.toBe('sent')
    await expect(reportConsoleMiss({ point: 'runquery_unparsed' }, Date.parse('2026-12-22T00:00:01Z'))).resolves.toBe(
      'sent',
    )

    expect(missCalls(calls).map((call) => bodyOf(call).point)).toEqual([
      'runquery_unparsed',
      'doclist_unparsed',
      'runquery_unparsed',
    ])

    // Yesterday's entry is deleted.
    const { [CONSOLE_MISS_SENT_KEY]: stored } = await fakeBrowser.storage.local.get(CONSOLE_MISS_SENT_KEY)
    expect(stored).toEqual({ 'runquery_unparsed@2.0.8': '2026-12-22' })
  })

  it('does not record a report that could not be sent, so the next detection sends it again', async () => {
    stubFetch(503)
    await expect(reportConsoleMiss({ point: 'runquery_unparsed' }, NOW)).resolves.toBe('failed')

    const calls = stubFetch()
    await expect(reportConsoleMiss({ point: 'runquery_unparsed' }, NOW)).resolves.toBe('sent')
    expect(missCalls(calls)).toHaveLength(1)
  })

  it('does not send in Firefox when technical data is declined', async () => {
    const calls = stubFetch()
    denyTechnicalData()

    await expect(reportConsoleMiss({ point: 'runquery_unparsed' }, NOW)).resolves.toBe('not_allowed')
    expect(calls).toHaveLength(0)
  })

  it('does not send an unknown point', async () => {
    const calls = stubFetch()

    await expect(reportConsoleMiss({ point: 'capture_stale' }, NOW)).resolves.toBe('bad_point')
    await expect(reportConsoleMiss({ point: 'projects/p' }, NOW)).resolves.toBe('bad_point')
    expect(calls).toHaveLength(0)
  })

  it('selftest goes without the once-per-day limit and leaves nothing in Mixpanel', async () => {
    const calls = stubFetch()

    await reportConsoleMiss({ point: 'selftest' }, NOW)
    await reportConsoleMiss({ point: 'selftest' }, NOW)

    expect(missCalls(calls)).toHaveLength(2)
    expect(calls.filter((call) => call.url.includes('mixpanel'))).toHaveLength(0)
  })

  it('leaves console_miss in Mixpanel too', async () => {
    const calls = stubFetch()

    await reportConsoleMiss({ point: 'doclist_unparsed', shape: 'documents2' }, NOW)

    const mixpanel = calls.filter((call) => call.url.includes('mixpanel'))
    expect(mixpanel.length).toBeGreaterThan(0)
    expect(String(mixpanel[0]?.init.body)).toContain('console_miss')
  })

  it('the message handler passes on only the known fields', async () => {
    const calls = stubFetch()

    await consoleMissHandler.reportConsoleMiss?.({ point: 'doclist_unparsed', lang: 'en', email: 'a@b.c' }, {} as any)

    expect(bodyOf(missCalls(calls)[0])).not.toHaveProperty('email')
  })
})
