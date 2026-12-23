import type { MessageHandler } from './type'
import { track } from '../analytics/track'
import { noteEmail } from '../identity'
import { maskQueryInUrl } from '../../../utils/consoleQuery'

export const analyticsHandler: MessageHandler = {
  async track(data, ctx) {
    const { event } = data

    if (typeof event !== 'string') {
      throw new Error('no event name')
    }

    const props = data.props ?? {}

    // The console account email read by the content script arrives as is. It is null if it could not be read. It is a
    // property, not the identity: distinct_id is the install UUID (identity.ts), and the email is included as
    // `account_email` for display (docs/analytics.md). The path that drew a random number for events without it was
    // removed on 2026-09-12; the install UUID is now the base to fall back on.
    const accountEmail = typeof data.accountEmail === 'string' && data.accountEmail ? data.accountEmail : null

    // A sender without a tab is the popup (the `popup` of `ui_view`). Before 2026-09-17 such messages were silently
    // dropped, because only console events came through this path. Only the tab properties are left out; the rest is
    // the same.
    // The tab title is not included (2026-12-23).
    const tab = ctx.tab
      ? {
          ...currentUrlProps(ctx.tab.url),
          $screen_height: ctx.tab.height,
          $screen_width: ctx.tab.width,
        }
      : {}

    const queued = await track(event, {
      ...props,
      ...tab,
      // If there is none, the key itself is left out, so that Mixpanel's `is not set` shows the share.
      ...(accountEmail ? { account_email: accountEmail } : {}),
    })

    if (queued && accountEmail) {
      // The profile $email is for display. Its failure does not block the event.
      try {
        await noteEmail(accountEmail)
      } catch (e) {
        console.log(e)
      }
    }
  },
}

/**
 * The URL of the sending tab as `$current_url`. **For our own extension pages the query and hash are removed**: since
 * 2026-09-26 an extension page that opens as a tab (the read meter, `meter.html?session=<session ID>`) sends `ui_view`,
 * and that query only means something on this device, so there is no reason for it to leave. Only which page it is (the
 * path) is kept.
 *
 * Console URLs keep everything but one thing: including the project ID and collection path is the contract there (the
 * consent declaration in wxt.config.ts, docs/analytics.md), but **the filter values in `query` are masked** (2026-12-23,
 * `maskQueryInUrl` in utils/consoleQuery.ts). `query_unread: true` means that `query` had a grammar we do not know and
 * was cut where the reading stopped.
 */
function currentUrlProps(url: string | undefined): { $current_url?: string; query_unread?: true } {
  if (typeof url !== 'string') {
    return {}
  }

  const own = withoutOwnQuery(url)

  if (own !== null) {
    return { $current_url: own }
  }

  const masked = maskQueryInUrl(url)

  return { $current_url: masked.url, ...(masked.unread ? { query_unread: true } : {}) }
}

/** The URL of our own extension page without its query and hash. Null for any other page. */
function withoutOwnQuery(url: string): string | null {
  let extensionRoot: string

  try {
    extensionRoot = browser.runtime.getURL('/')
  } catch (e) {
    console.log(e)
    return null
  }

  if (!extensionRoot || !url.startsWith(extensionRoot)) {
    return null
  }

  const end = url.search(/[?#]/)

  return end === -1 ? url : url.slice(0, end)
}
