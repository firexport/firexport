import type { Browser } from 'wxt/browser'

import { CONSOLE_URL_PATTERN } from '../analytics/consoleTabs'
import type { MessageHandler } from './type'

// `openReadMeter` of the read meter (2026-09-26). Clicking the `Console usage` tab (`Read meter` until 2026-12-11) at
// the end of the console's tab bar makes that console tab send it, and the extension page (`meter.html`) opens in **a
// new tab right next to that console tab**. The read meter button in the header of the toolbar popup sends it too
// (2026-09-27), a way that is always there even for someone who hid the tab in the console. In that case there is no
// sending tab, so the console tab being viewed is looked up (below).
//
// **Permissions.** `tabs.create` needs no permission. The manifest stays as it is.
// **`web_accessible_resources` is not needed either**: the page is opened by the extension (background), not by the
// console page navigating to it. This is the difference from the logo asset in the console (ui/logoUrl.ts), which the
// console page loads with an `<img>` and therefore has to be exposed.
//
// **The session ID is accepted only by its shape.** It goes into the URL as is, so anything not of this shape (letters,
// digits, `-`, up to 64 characters) is dropped and the page opens without a query; which session to show is then up to
// the page (entrypoints/meter/). If the ID on the writing side (app.content/firestore/readMeter.ts) changed to
// something outside this shape, the page would **always** open without a query, and without an error.
// `test/background.openReadMeter.test.ts` pins the shape.

const SESSION_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/

export function readMeterPageUrl(session: unknown): string {
  const page = browser.runtime.getURL('/meter.html')

  return typeof session === 'string' && SESSION_ID_PATTERN.test(session)
    ? `${page}?session=${encodeURIComponent(session)}`
    : page
}

export const readMeterHandler: MessageHandler = {
  async openReadMeter(data, sender) {
    // INFO: If the sender has no tab, it is the toolbar popup (2026-09-27; the way that is always there even if the tab
    // in the console is hidden). Then the console tab being viewed is looked up and asked for its session ID, and the
    // same page as on a click of the tab (that tab's numbers first) opens next to it. If the tab being viewed is not
    // the console, the page opens in the current window without a session (it shows the totals of this device).
    const tab = sender.tab ?? (await activeConsoleTab())
    const session = sender.tab ? data?.session : await askSession(tab)
    const url = readMeterPageUrl(session)
    const properties: Browser.tabs.CreateProperties = { url }

    // Right after the sending console tab, in the same window. Unknown fields are not set, which falls back to the
    // browser's default (the end of the current window).
    if (tab?.id !== undefined) {
      properties.openerTabId = tab.id
    }

    if (tab?.index !== undefined) {
      properties.index = tab.index + 1
    }

    if (tab?.windowId !== undefined) {
      properties.windowId = tab.windowId
    }

    try {
      await browser.tabs.create(properties)
    } catch (e) {
      // INFO: The position fields are a convenience. If the browser rejects them (the window was closed in the
      // meantime, or a browser that does not know `openerTabId`; not measured), opening at the end of the window is
      // better than a clicked tab that does nothing.
      console.log(e)
      await browser.tabs.create({ url })
    }

    return { opened: true }
  },
}

/**
 * The active tab of the current window, if it is the console. The url filter of `tabs.query` works through the console
 * host permission (same as analytics/consoleTabs.ts; there is no `tabs` permission). undefined if it is not found.
 */
async function activeConsoleTab(): Promise<Browser.tabs.Tab | undefined> {
  try {
    const [active] = await browser.tabs.query({ url: CONSOLE_URL_PATTERN, active: true, lastFocusedWindow: true })

    return active
  } catch (e) {
    console.log(e)
    return undefined
  }
}

/**
 * The read meter session ID of that console tab (`readMeterSession` of the content script, app.content/index.ts).
 * undefined if there is no answer (a tab that was already open before the install has no content script); the page then
 * opens without a session.
 */
async function askSession(tab: Browser.tabs.Tab | undefined): Promise<unknown> {
  if (tab?.id === undefined) {
    return undefined
  }

  try {
    const response = await browser.tabs.sendMessage(tab.id, { type: 'readMeterSession' })

    return (response as { data?: { session?: unknown } } | undefined)?.data?.session
  } catch (e) {
    console.log(e)
    return undefined
  }
}
