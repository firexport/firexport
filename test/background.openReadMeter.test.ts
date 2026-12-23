import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { readMeterHandler, readMeterPageUrl } from '../entrypoints/background/message/readMeter.message'

// **This is a regression test** for `openReadMeter` of the read meter (background/message/readMeter.message.ts,
// 2026-09-26). When the `Console usage` tab (`Read meter` until 2026-12-11) in the console's tab bar sends it, the
// extension page (`meter.html`) opens in a new tab **right next to the console tab that sent it**. The session ID is
// only accepted after checking its shape (it goes into the URL as is).
//
// There are no real tabs: `tabs.create` is replaced with a stub. **Whether it works without permissions, and whether
// the page opens without `web_accessible_resources`, cannot be seen here** (the dev manifest has `tabs` added). Whether
// Firefox accepts `openerTabId` cannot be seen either; only the path that reopens without a position after a refusal is
// covered here.

const PAGE = () => fakeBrowser.runtime.getURL('/meter.html')
const SESSION = 'b3c1c2de-0f5e-4a8d-9a57-2b1f5e0c9d11'

const CONSOLE_TAB = {
  id: 41,
  index: 2,
  windowId: 7,
  url: 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data',
}

function stubCreate(impl?: (properties: unknown) => Promise<unknown>) {
  const create = vi.fn(impl ?? (async () => ({ id: 99 })))

  ;(fakeBrowser.tabs as unknown as { create: unknown }).create = create

  return create
}

function sender(tab?: object) {
  return (tab === undefined ? {} : { tab }) as any
}

/**
 * Replaces `tabs.query`, the "active console tab of the current window" that the popup path asks for. Keeps the
 * conditions it received.
 */
function stubQuery(tabs: object[]) {
  const query = vi.fn(async () => tabs)

  ;(fakeBrowser.tabs as unknown as { query: unknown }).query = query

  return query
}

/**
 * Replaces `tabs.sendMessage`: the content script of a console tab answering with its session ID
 * (app.content/index.ts).
 */
function stubSendMessage(impl: (tabId: number, message: unknown) => Promise<unknown>) {
  const sendMessage = vi.fn(impl)

  ;(fakeBrowser.tabs as unknown as { sendMessage: unknown }).sendMessage = sendMessage

  return sendMessage
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('readMeterPageUrl', () => {
  it('adds the session ID as ?session= when its shape is right', () => {
    expect(readMeterPageUrl(SESSION)).toBe(`${PAGE()}?session=${SESSION}`)
    expect(readMeterPageUrl('a')).toBe(`${PAGE()}?session=a`)
    expect(readMeterPageUrl('x'.repeat(64))).toBe(`${PAGE()}?session=${'x'.repeat(64)}`)
  })

  it.each([
    ['empty string', ''],
    ['space', 'a b'],
    ['path', '../popup.html'],
    ['query', 'a&b=c'],
    ['hash', 'a#b'],
    ['65 characters', 'x'.repeat(65)],
    ['Hangul', '세션'],
    ['number', 123],
    ['missing', undefined],
    ['null', null],
    ['object', { id: SESSION }],
  ])('drops a malformed value and opens without a query: %s', (_label, session) => {
    expect(readMeterPageUrl(session)).toBe(PAGE())
  })

  it('is the address of an extension page, not of the console or an outside site', () => {
    expect(PAGE().endsWith('/meter.html')).toBe(true)
    expect(readMeterPageUrl(SESSION).startsWith(PAGE())).toBe(true)
  })
})

describe('openReadMeter', () => {
  it('opens immediately to the right of the console tab that sent it, in the same window, with that tab as opener', async () => {
    const create = stubCreate()

    const result = await readMeterHandler.openReadMeter?.({ session: SESSION }, sender(CONSOLE_TAB))

    expect(result).toEqual({ opened: true })
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({
      url: `${PAGE()}?session=${SESSION}`,
      openerTabId: 41,
      index: 3,
      windowId: 7,
    })
  })

  it('drops a malformed session and opens', async () => {
    const create = stubCreate()

    await readMeterHandler.openReadMeter?.({ session: '../x' }, sender(CONSOLE_TAB))

    expect(create.mock.calls[0]?.[0]).toMatchObject({ url: PAGE() })
  })

  it('opens without data too', async () => {
    const create = stubCreate()

    await readMeterHandler.openReadMeter?.(undefined, sender(CONSOLE_TAB))

    expect(create.mock.calls[0]?.[0]).toMatchObject({ url: PAGE() })
  })

  it('when it came from outside a tab (the popup) and no console tab is in view, opens with neither session nor position fields: unknown fields are not even set to undefined', async () => {
    const create = stubCreate()
    stubQuery([])

    // The popup does not send a session. Even if it did, it is not trusted: from outside a tab, only the session
    // obtained by asking that console tab is used.
    await readMeterHandler.openReadMeter?.({ session: SESSION }, sender())

    expect(create.mock.calls[0]?.[0]).toStrictEqual({ url: PAGE() })
  })

  it('sets only the tab fields that exist when some are missing', async () => {
    const create = stubCreate()

    await readMeterHandler.openReadMeter?.({ session: SESSION }, sender({ index: 0 }))

    expect(create.mock.calls[0]?.[0]).toStrictEqual({ url: `${PAGE()}?session=${SESSION}`, index: 1 })
  })

  it('opens again without a position when the browser refuses the position fields', async () => {
    const create = stubCreate(async (properties) => {
      if ((properties as { openerTabId?: number }).openerTabId !== undefined) {
        throw new Error('Invalid tab ID')
      }

      return { id: 99 }
    })

    const result = await readMeterHandler.openReadMeter?.({ session: SESSION }, sender(CONSOLE_TAB))

    expect(result).toEqual({ opened: true })
    expect(create).toHaveBeenCalledTimes(2)
    expect(create.mock.calls[1]?.[0]).toStrictEqual({ url: `${PAGE()}?session=${SESSION}` })
  })

  it('throws when it cannot open even without a position: the message envelope returns it as an error', async () => {
    stubCreate(async () => {
      throw new Error('tabs.create failed')
    })

    await expect(readMeterHandler.openReadMeter?.({ session: SESSION }, sender(CONSOLE_TAB))).rejects.toThrow(
      'tabs.create failed',
    )
  })
})

describe('registration in the message router', () => {
  it("routes type 'openReadMeter' to this handler and answers with the { opened: true } envelope", async () => {
    // INFO: the router tries to flush the analytics queue after answering. With an empty queue it sends nothing, but
    // fetch is blocked so that nothing leaks out.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    )

    try {
      const create = stubCreate()
      const { messageHandler } = await import('../entrypoints/background/message')

      const response = await new Promise((resolve) => {
        messageHandler({ type: 'openReadMeter', data: { session: SESSION } }, sender(CONSOLE_TAB), resolve)
      })

      expect(response).toEqual({ data: { opened: true }, error: null })
      expect(create).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// 2026-09-27: the read meter button in the header of the toolbar popup. This route is always in the popup, even when
// the tab in the console is hidden. The sender has no tab, so it finds the active console tab of the current window and
// opens with that tab's session, next to that tab.
describe('openReadMeter: from the toolbar popup (regression)', () => {
  it('asks the console tab in view for its session and opens next to that tab with it', async () => {
    const create = stubCreate()
    const query = stubQuery([CONSOLE_TAB])
    const sendMessage = stubSendMessage(async () => ({ data: { session: SESSION } }))

    await readMeterHandler.openReadMeter?.({}, sender())

    expect(query).toHaveBeenCalledWith({
      url: 'https://console.firebase.google.com/*',
      active: true,
      lastFocusedWindow: true,
    })
    expect(sendMessage).toHaveBeenCalledWith(CONSOLE_TAB.id, { type: 'readMeterSession' })
    expect(create.mock.calls[0]?.[0]).toStrictEqual({
      url: `${PAGE()}?session=${SESSION}`,
      openerTabId: CONSOLE_TAB.id,
      index: CONSOLE_TAB.index + 1,
      windowId: CONSOLE_TAB.windowId,
    })
  })

  it('when that tab does not answer (it was open before the install), opens next to it without a session', async () => {
    const create = stubCreate()
    stubQuery([CONSOLE_TAB])
    stubSendMessage(async () => {
      throw new Error('Could not establish connection. Receiving end does not exist.')
    })

    await readMeterHandler.openReadMeter?.({}, sender())

    expect(create.mock.calls[0]?.[0]).toStrictEqual({
      url: PAGE(),
      openerTabId: CONSOLE_TAB.id,
      index: CONSOLE_TAB.index + 1,
      windowId: CONSOLE_TAB.windowId,
    })
  })

  it('drops an answered session that is malformed', async () => {
    const create = stubCreate()
    stubQuery([CONSOLE_TAB])
    stubSendMessage(async () => ({ data: { session: '../popup.html' } }))

    await readMeterHandler.openReadMeter?.({}, sender())

    expect(create.mock.calls[0]?.[0]).toMatchObject({ url: PAGE() })
  })

  it('opens the page even when looking for the tab throws', async () => {
    const create = stubCreate()
    ;(fakeBrowser.tabs as unknown as { query: unknown }).query = vi.fn(async () => {
      throw new Error('boom')
    })

    const result = await readMeterHandler.openReadMeter?.({}, sender())

    expect(result).toEqual({ opened: true })
    expect(create.mock.calls[0]?.[0]).toStrictEqual({ url: PAGE() })
  })
})
