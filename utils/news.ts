// News (2026-12-13). New features and notices are announced in **three places that do not interrupt work**: a line in
// the toast that ends a task (app.content/ui/DoneToast.tsx); the dot and the `New` mark on the button that holds the
// feature (app.content/ui/NewsMark.tsx); and the toolbar popup's line, news view and icon badge (popup/NewsView.tsx,
// background/news.ts). There are no dialogs that appear as soon as the console opens, no toasts that appear by
// themselves, and no OS notifications.
//
// **The list is static** (the same day). `NEWS` in this file is all of it and ships with a release; nothing is fetched
// from a server. So a feature that is not in the installed version is never announced, and there is no new permission
// and no network. The texts are in the tables of the nine languages (`news.items`). Nothing can be shown between
// releases (outages, urgent notices); if that becomes necessary, a list of the same shape can be fetched and merged.
//
// **For whom an item is unseen.** Its `since` (the release that carries it) is after this install's `baseline`, and it
// is not in `seen`. The background writes `baseline` once (`startNewsBaseline`): a new install gets the current version
// (it starts with all past news counted as seen), and an update gets the previous version (only what came after it is
// new). While it has not been written yet (`null`), **nothing is unseen**: as long as we do not know, we stay on the
// quiet side.
//
// **When an item counts as seen.** When the user looked at it on their own: opened the popup's news view (all of them),
// clicked `View` in a toast, clicked a button with a dot, or used the feature. A toast that appeared and went away does
// not count: the item just does not appear in a toast again (`toasted`), while the badge and the popup's line stay. The
// `New` mark is separate (`used`): it stays in its place until the feature is used once (even after the item was read
// in the news view, the place itself still shows which one is new).
//
// **The key name (`news`), the names of its four fields and the `id` of each item are a contract from the moment they
// ship**: changing one makes seen news appear again. It is in this device's `storage.local` and is not included in
// cloud save (what was seen is per device; a new device is a new install, so it has no past news).

import type { Locale } from './i18n/locale'
import type { Messages } from './i18n/messages/en'

export const NEWS_KEY = 'news'

/** `New` | `Notice`. */
export type NewsKind = 'feature' | 'notice'

/**
 * The spots for the dot and the `New` mark: the natural language field (`quick-question`; the dot is on the quick query
 * button that holds the field, the mark on the field), the Console usage tab in the Firestore tab row, and the chart
 * button in the query result header (`result-chart`; only the dot).
 */
export type NewsSpot = 'quick-question' | 'console-usage' | 'result-chart'

export type NewsItem = {
  /** The stored name. Do not change it. */
  id: string
  kind: NewsKind
  /**
   * The release (Chrome Web Store version) that **first carried** this item: it is new for installs that come from an
   * earlier version. It can differ from the release that shipped the feature: the first release with news (2.0.4) also
   * announces features of the release right before it (2.0.3), which had no place to announce them.
   */
  since: string
  /**
   * The version of the landing site's changelog entry that `View` goes to (`newsHref`): the release that shipped the
   * feature. Without it, `since` is used.
   */
  changelog?: string
  /** The slug of the landing site's blog post that `View` goes to instead of the changelog. */
  post?: string
  /**
   * `YYYY-MM-DD`: the date of that changelog entry or post (the same as in the landing site). The news view shows it.
   */
  date: string
  text: (t: Messages) => string
  /** The button that holds the feature. Without it there is no dot and no mark. */
  spot?: NewsSpot
}

/**
 * All the news, **newest first.** When a release has something to announce, add one entry at the front and put its text
 * in `news.items` of the nine languages. Old ones may be deleted (that drops them from the news view and removes the
 * mark at their spot). `test/news.test.ts` pins that ids are unique and the order is right.
 *
 * The first release with news is 2.0.4: its own notice (the Free plan) and the two features of the release right before
 * it, 2.0.3, are new, and those of 2.0.2 are past news that appear only in the list.
 */
export const NEWS: readonly NewsItem[] = [
  {
    // Firexport is open source (the repositories went public on 2026-12-23). `since` is the first release after that,
    // assumed to be 2.1.1: set it to the version that really ships. The landing site has to carry the post by then.
    id: 'open-source',
    kind: 'notice',
    since: '2.1.1',
    post: 'firexport-is-open-source',
    date: '2026-12-24',
    text: (t) => t.news.items.openSource,
  },
  {
    // Turning each feature on or off (2026-12-20, utils/featureSwitches.ts, the switches in the popup's buttons view).
    // It is not a button in the console, so it has no spot for a dot or mark: the toast, the popup and the badge
    // announce it. `since` and `date` are the release that ships this feature (2.0.8) and the date of its changelog
    // entry on the landing site (2026-12-22).
    id: 'feature-switches',
    kind: 'feature',
    since: '2.0.8',
    date: '2026-12-22',
    text: (t) => t.news.items.featureSwitches,
  },
  {
    // Ask Gemini about a query explain (2026-12-19~20, app.content/firestore/explainGemini/: a ✦ on every query explain
    // of the script, the query builder and the query editor, and on Enterprise as far as creating the indexes in the
    // answer). It has no spot for a dot or mark: the toast, the popup and the badge announce it. `since` and `date` are
    // the same release as `script-explain` below (2.0.7) and the date of its changelog entry on the landing site
    // (2026-12-20, by decision).
    id: 'explain-gemini',
    kind: 'feature',
    since: '2.0.7',
    date: '2026-12-20',
    text: (t) => t.news.items.explainGemini,
  },
  {
    // Query explain of the script (2026-12-19, app.content/firestore/jsQuery/JsQueryExplain.tsx, the `Query explain`
    // tab of the result card). It has no spot for a dot or mark: the toast, the popup and the badge announce it.
    // `since` and `date` are the release that ships this feature (2.0.7) and the date of its changelog entry on the
    // landing site (2026-12-20, by decision).
    id: 'script-explain',
    kind: 'feature',
    since: '2.0.7',
    date: '2026-12-20',
    text: (t) => t.news.items.scriptExplain,
  },
  {
    // Script (2026-12-16, app.content/firestore/jsQuery/). Its entry is the console's view switcher (a slot in the
    // light DOM, jsQuery/gate.tsx), so it has no spot for a dot or mark: the toast, the popup and the badge announce
    // it. `since` and `date` are the release that shipped this feature (2.0.5) and the date of its changelog entry on
    // the landing site.
    id: 'script',
    kind: 'feature',
    since: '2.0.5',
    date: '2026-12-16',
    text: (t) => t.news.items.jsQuery,
  },
  {
    // The query result chart (2026-12-15, app.content/firestore/chart/). `since` and `date` are the release that
    // shipped this feature (2.0.5) and the date of its changelog entry on the landing site.
    id: 'result-chart',
    kind: 'feature',
    since: '2.0.5',
    date: '2026-12-16',
    text: (t) => t.news.items.resultChart,
    spot: 'result-chart',
  },
  {
    // This is the feature for querying in plain words. Its `spot` only happens to be the quick query box; it is not a
    // quick query feature (the text does not say 'quick query').
    id: 'query-in-words',
    kind: 'feature',
    since: '2.0.4',
    changelog: '2.0.3',
    date: '2026-12-13',
    text: (t) => t.news.items.queryInWords,
    spot: 'quick-question',
  },
  {
    id: 'free-plan-one-project',
    kind: 'notice',
    since: '2.0.4',
    date: '2026-12-13',
    text: (t) => t.news.items.freePlanOneProject,
  },
  {
    id: 'console-usage',
    kind: 'feature',
    since: '2.0.4',
    changelog: '2.0.3',
    date: '2026-12-13',
    text: (t) => t.news.items.consoleUsage,
    spot: 'console-usage',
  },
  {
    id: 'quick-query-auto-name',
    kind: 'feature',
    since: '2.0.2',
    date: '2026-12-11',
    text: (t) => t.news.items.quickQueryAutoName,
  },
]

export type NewsState = {
  /** News up to this version counts as seen. `null` means not known yet: nothing is unseen. */
  baseline: string | null
  /** Items the user looked at on their own. */
  seen: string[]
  /** Items that appeared in a toast once: they do not appear in a toast again. */
  toasted: string[]
  /** Items whose feature was used once: the `New` mark is removed. */
  used: string[]
}

export const EMPTY_NEWS_STATE: NewsState = { baseline: null, seen: [], toasted: [], used: [] }

export function toNewsState(stored: unknown): NewsState {
  const record = isRecord(stored) ? stored : {}

  return {
    baseline: typeof record.baseline === 'string' && isVersion(record.baseline) ? record.baseline : null,
    seen: toIds(record.seen),
    toasted: toIds(record.toasted),
    used: toIds(record.used),
  }
}

/**
 * Compares `2.0.10` and `2.0.9` as numbers: positive if the first is greater. If the number of parts differs, a missing
 * part is 0.
 */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)

  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)

    if (diff !== 0) {
      return diff
    }
  }

  return 0
}

/**
 * Whether the item is new to this install: it is in a release after `baseline`. If that is unknown (`null`), it is not.
 */
function isAfterBaseline(item: NewsItem, state: NewsState): boolean {
  return state.baseline !== null && compareVersions(item.since, state.baseline) > 0
}

export function isNewsUnseen(item: NewsItem, state: NewsState): boolean {
  return isAfterBaseline(item, state) && !state.seen.includes(item.id)
}

/** Unseen news, newest first. This is the number on the badge, and the first one is the popup's line. */
export function unseenNews(state: NewsState): NewsItem[] {
  return NEWS.filter((item) => isNewsUnseen(item, state))
}

/**
 * The one item to show in a toast: the newest that is unseen and has never appeared in a toast. `null` if there is
 * none.
 */
export function toastNews(state: NewsState): NewsItem | null {
  return NEWS.find((item) => isNewsUnseen(item, state) && !state.toasted.includes(item.id)) ?? null
}

/**
 * The two marks of a spot. `dot` is the dot on the button (unseen news), and `tag` is the `New` next to what was added
 * (not used yet; it stays even after reading the item in the news view). A new install has neither.
 */
export function spotNews(spot: NewsSpot, state: NewsState): { dot: NewsItem | null; tag: NewsItem | null } {
  const here = NEWS.filter((item) => item.spot === spot && isAfterBaseline(item, state))

  return {
    dot: here.find((item) => !state.seen.includes(item.id)) ?? null,
    tag: here.find((item) => !state.used.includes(item.id)) ?? null,
  }
}

/**
 * Where `View` goes: the blog post in that language if the item has one, otherwise the entry of that version in the
 * landing site's changelog (`/changelog/#v2-0-3`, the same shape as the landing site's `entryAnchor`).
 */
export function newsHref(item: NewsItem, locale: Locale): string {
  if (item.post !== undefined) {
    // The landing site's own prefixes: English has none, the others are the language in lower case (`/zh-tw/`).
    return `https://firexport.dev/${locale === 'en' ? '' : `${locale.toLowerCase()}/`}blog/${item.post}/`
  }

  return `https://firexport.dev/changelog/#v${(item.changelog ?? item.since).replaceAll('.', '-')}`
}

/** The date of an item in the format of that language, such as `December 13`. The year is not written. */
export function formatNewsDate(item: NewsItem, intl: string): string {
  const [year = 0, month = 1, day = 1] = item.date.split('-').map(Number)

  return new Date(year, month - 1, day).toLocaleDateString(intl, { month: 'long', day: 'numeric' })
}

export async function readNewsState(): Promise<NewsState> {
  try {
    const stored = await browser.storage.local.get(NEWS_KEY)

    return toNewsState(stored?.[NEWS_KEY])
  } catch (e) {
    console.log(e)
    return EMPTY_NEWS_STATE
  }
}

/**
 * Reads, changes and writes. **It does not throw**: failing to write news must not block what the user was doing (it
 * just appears once more next time). It does not write when nothing changed. Fields this build does not know are kept
 * (like writeDisplayOptions).
 */
function updateNewsState(change: (state: NewsState) => NewsState): Promise<void> {
  // Writes within one screen are queued: if another write gets in between a read and its write, the earlier one is
  // erased (as when `View` is clicked as soon as the toast appears).
  const run = updateQueue.then(() => applyNewsChange(change))

  updateQueue = run

  return run
}

let updateQueue: Promise<void> = Promise.resolve()

async function applyNewsChange(change: (state: NewsState) => NewsState): Promise<void> {
  try {
    const stored = (await browser.storage.local.get(NEWS_KEY))?.[NEWS_KEY]
    const before = toNewsState(stored)
    const after = change(before)

    if (isSameNewsState(before, after)) {
      return
    }

    await browser.storage.local.set({ [NEWS_KEY]: { ...(isRecord(stored) ? stored : {}), ...after } })
  } catch (e) {
    console.log(e)
  }
}

/** The user looked at it on their own: the popup's news view, `View` in a toast, or a button with a dot. */
export function markNewsSeen(ids: readonly string[]): Promise<void> {
  return updateNewsState((state) => ({ ...state, seen: union(state.seen, ids) }))
}

/** It appeared in a toast once. */
export function markNewsToasted(id: string): Promise<void> {
  return updateNewsState((state) => ({ ...state, toasted: union(state.toasted, [id]) }))
}

/** The feature was used, which also counts as seen. */
export function markNewsUsed(id: string): Promise<void> {
  return updateNewsState((state) => ({ ...state, seen: union(state.seen, [id]), used: union(state.used, [id]) }))
}

/**
 * Writes `baseline` once (background, on `runtime.onInstalled` and `onStartup`). An existing one is kept. A new install
 * (`install`) gets the current version, an update (`update`) the previous version, and anything else (a browser update,
 * waking up without a record) the current version: when we do not know, we stay on the quiet side.
 */
export function startNewsBaseline(
  reason: string | null,
  previousVersion: string | undefined,
  currentVersion: string,
): Promise<void> {
  return updateNewsState((state) => {
    if (state.baseline !== null) {
      return state
    }

    const baseline =
      reason === 'update' && previousVersion && isVersion(previousVersion) ? previousVersion : currentVersion

    return isVersion(baseline) ? { ...state, baseline } : state
  })
}

/**
 * Listens to what another screen wrote (console tab ↔ popup ↔ background). In an environment without
 * `storage.onChanged` (such as the onboarding demo, removed on 2026-11-23) it does nothing.
 */
export function watchNewsState(listener: (state: NewsState) => void): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handle = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = areaName === 'local' ? changes[NEWS_KEY] : undefined

    if (change !== undefined) {
      listener(toNewsState(change.newValue))
    }
  }

  onChanged.addListener(handle)

  return () => {
    onChanged.removeListener(handle)
  }
}

function isSameNewsState(a: NewsState, b: NewsState): boolean {
  return (
    a.baseline === b.baseline &&
    isSameIds(a.seen, b.seen) &&
    isSameIds(a.toasted, b.toasted) &&
    isSameIds(a.used, b.used)
  )
}

function isSameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function union(ids: readonly string[], more: readonly string[]): string[] {
  return [...ids, ...more.filter((id) => !ids.includes(id))]
}

function toIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
}

function isVersion(value: string): boolean {
  return /^\d+(\.\d+)*$/.test(value)
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
