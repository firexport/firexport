import { NEWS_KEY, readNewsState, startNewsBaseline, unseenNews } from '../../utils/news'

// The two background parts of the news (2026-12-13, utils/news.ts): recording the `baseline` once, and keeping the
// badge of the toolbar icon equal to the number of unread news.
//
// - **baseline.** `runtime.onInstalled` passes the reason and the previous version: for a new install it is the current
//   version (starts without past news), for an update the previous version (only the news after it is new). `onStartup`
//   calls it once too: if it woke up without a record, it is the current version (the quiet side). If there already is
//   one, both leave it alone.
// - **Badge.** The number of unread news (`action.setBadgeText`), removed at 0. This is the only place visible outside
//   the console. When the popup's news view is opened or an item counts as read in the console, `storage.onChanged`
//   updates it again (index.ts). No permission is needed. In Firefox (MV2) it is `browserAction`.
//
// Does not throw: failing to draw the badge does not block other startup work.

/** The background of the badge: the console's primary color (light). It is not red (this is news, not a warning). */
const BADGE_COLOR = '#1a73e8'

type BadgeApi = Pick<typeof browser.action, 'setBadgeText' | 'setBadgeBackgroundColor'> &
  Partial<Pick<typeof browser.action, 'setBadgeTextColor'>>

function badgeApi(): BadgeApi | undefined {
  return browser.action ?? (browser as unknown as { browserAction?: BadgeApi }).browserAction
}

export async function onNewsInstalled(reason: string, previousVersion: string | undefined): Promise<void> {
  await startNewsBaseline(reason, previousVersion, browser.runtime.getManifest().version)
  await syncNewsBadge()
}

export async function onNewsStartup(): Promise<void> {
  await startNewsBaseline(null, undefined, browser.runtime.getManifest().version)
  await syncNewsBadge()
}

export function touchesNews(changes: { [key: string]: unknown }, areaName: string): boolean {
  return areaName === 'local' && NEWS_KEY in changes
}

export async function syncNewsBadge(): Promise<void> {
  try {
    const api = badgeApi()

    if (!api) {
      return
    }

    const count = unseenNews(await readNewsState()).length

    await api.setBadgeText({ text: count > 0 ? String(count) : '' })

    if (count > 0) {
      await api.setBadgeBackgroundColor({ color: BADGE_COLOR })
      await api.setBadgeTextColor?.({ color: '#ffffff' })
    }
  } catch (e) {
    console.log(e)
  }
}
