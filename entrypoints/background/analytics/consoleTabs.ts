// The number of Firebase console tabs open at the moment of install: `console_tabs` and `firestore_tabs` of `installed`
// (2026-09-21).
//
// **Why count them.** An install without a single `page_view` afterwards can be one of two cases. One is "the console
// was not opened", the other is "it was installed with the console already open": Chrome **does not inject** the
// manifest's content scripts **into tabs that were already open before the install.** In such a tab there is no
// extension and no `page_view` until a refresh. The two cases look exactly the same in the data, so this counts whether
// such a tab existed at the moment of install.
//
// **No URL is sent. Only the counts are.** Which project it was does not matter for this question.
//
// **Permissions.** The url filter of `tabs.query({ url })` works only with the `tabs` permission or a host permission
// for that URL. Without one, it **silently ignores the filter and returns all tabs without a url**. That is why the
// console is in host_permissions of wxt.config.ts (the `tabs` permission would add a new "Read your browsing history"
// warning, which would turn off every existing install on update). If tabs without a url still show up, the filter is
// taken not to have worked and no count is given.
// Giving 0 would be indistinguishable from "there was no console tab".
//
// The dev manifest gets the `tabs` permission. That counting works in dev does not mean it works with the production
// permissions.

export const CONSOLE_URL_PATTERN = 'https://console.firebase.google.com/*'

const CONSOLE_HOST = 'console.firebase.google.com'

export type ConsoleTabCounts = {
  /** The number of console tabs that were open. */
  console_tabs: number
  /** How many of them were on a Firestore screen (tabs with `firestore` in the path). */
  firestore_tabs: number
}

/**
 * Counts console tabs and Firestore tabs in a list of urls. A pure function.
 *
 * null if even one item has no url: it means the url filter was ignored and all tabs came back, so the count cannot be
 * trusted. An empty string is a tab that is still loading, which is different from having no url (it is not the
 * console, so it is not counted).
 */
export function countConsoleTabs(urls: readonly (string | undefined)[]): ConsoleTabCounts | null {
  let consoleTabs = 0
  let firestoreTabs = 0

  for (const url of urls) {
    if (url === undefined) {
      return null
    }

    const parsed = parseUrl(url)

    if (parsed?.host !== CONSOLE_HOST) {
      continue
    }

    consoleTabs += 1

    if (parsed.pathname.split('/').includes('firestore')) {
      firestoreTabs += 1
    }
  }

  return { console_tabs: consoleTabs, firestore_tabs: firestoreTabs }
}

function parseUrl(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    // Such as the empty string of a tab that is loading. Not the console.
    return null
  }
}

/**
 * Counts the console tabs open now. null if they cannot be counted; `installed` then goes out without those two keys.
 */
export async function readConsoleTabs(): Promise<ConsoleTabCounts | null> {
  try {
    const tabs = await browser.tabs.query({ url: CONSOLE_URL_PATTERN })

    return countConsoleTabs(tabs.map((tab) => tab.url))
  } catch (e) {
    console.log(e)
    return null
  }
}
