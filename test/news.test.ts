import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { onNewsInstalled, onNewsStartup, syncNewsBadge, touchesNews } from '../entrypoints/background/news'
import { MESSAGES } from '../utils/i18n/messages'
import {
  EMPTY_NEWS_STATE,
  NEWS,
  NEWS_KEY,
  compareVersions,
  formatNewsDate,
  markNewsSeen,
  markNewsToasted,
  markNewsUsed,
  newsHref,
  readNewsState,
  spotNews,
  startNewsBaseline,
  toNewsState,
  toastNews,
  unseenNews,
  watchNewsState,
} from '../utils/news'
import type { NewsItem, NewsState } from '../utils/news'

// News (2026-12-13, utils/news.ts, entrypoints/background/news.ts): the promises of the list, the rule for whom an item
// is unseen, storage, and the toolbar badge.
// It pins that a new install has no past news; that for an update only what came after the previous version is new;
// that it is quiet when it does not know (no `baseline`); that having appeared in a toast does not count as seen; that
// the `New` mark stays until the feature is used; and that the badge is the number of unseen items (cleared at 0).
//
// What cannot be seen here: the badge picture of a real browser and the values `runtime.onInstalled` passes (checked in
// the development browser).

const state = (patch: Partial<NewsState> = {}): NewsState => ({ ...EMPTY_NEWS_STATE, ...patch })

/** The item at `index` in the list. If there is none, the test is wrong. */
function newsAt(index: number): NewsItem {
  const item = NEWS.at(index)

  if (item === undefined) {
    throw new Error(`no news at ${index}`)
  }

  return item
}

/** Before the oldest `since` in the list: a baseline that makes everything new. */
const BEFORE_ALL = '0.0.1'
/** After every `since` in the list: a baseline with nothing new. */
const AFTER_ALL = '999.0.0'

async function stored(): Promise<any> {
  return (await fakeBrowser.storage.local.get(NEWS_KEY))[NEWS_KEY]
}

describe('NEWS: the promises of the list', () => {
  it('ids are unique (they are the stored names)', () => {
    const ids = NEWS.map((item) => item.id)

    expect(new Set(ids).size).toBe(ids.length)
  })

  it('newest first: in descending order of `since`', () => {
    for (let i = 1; i < NEWS.length; i++) {
      const [newer, older] = [newsAt(i - 1), newsAt(i)]

      expect(compareVersions(newer.since, older.since), `${newer.id} → ${older.id}`).toBeGreaterThanOrEqual(0)
    }
  })

  it('versions and dates have the right shape', () => {
    for (const item of NEWS) {
      expect(item.since, item.id).toMatch(/^\d+\.\d+\.\d+(\.\d+)?$/)
      expect(item.changelog ?? item.since, item.id).toMatch(/^\d+\.\d+\.\d+(\.\d+)?$/)
      expect(item.date, item.id).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })

  it('the texts exist in all nine languages, are not empty and are one line', () => {
    for (const [locale, table] of Object.entries(MESSAGES)) {
      for (const item of NEWS) {
        const text = item.text(table)

        expect(text.trim(), `${locale}: ${item.id}`).not.toBe('')
        expect(text, `${locale}: ${item.id}`).not.toContain('\n')
      }
    }
  })

  it('`View` goes to that version in the changelog of the landing site (the same shape as its entryAnchor)', () => {
    const item: NewsItem = { id: 'x', kind: 'feature', since: '2.0.10', date: '2026-12-13', text: () => 'x' }

    expect(newsHref(item, 'en')).toBe('https://firexport.dev/changelog/#v2-0-10')
    expect(newsHref({ ...item, changelog: '2.0.3' }, 'en')).toBe('https://firexport.dev/changelog/#v2-0-3')
  })

  it('`View` of an item with a blog post goes to the post in that language (the prefixes of the landing site)', () => {
    const item: NewsItem = {
      id: 'x',
      kind: 'notice',
      since: '2.1.1',
      post: 'a-post',
      date: '2026-12-24',
      text: () => 'x',
    }

    expect(newsHref(item, 'en')).toBe('https://firexport.dev/blog/a-post/')
    expect(newsHref(item, 'ko')).toBe('https://firexport.dev/ko/blog/a-post/')
    expect(newsHref(item, 'zh-TW')).toBe('https://firexport.dev/zh-tw/blog/a-post/')
  })

  it('the date is month and day in that language, without the year', () => {
    const item: NewsItem = { id: 'x', kind: 'feature', since: '2.0.3', date: '2026-12-13', text: () => 'x' }

    expect(formatNewsDate(item, 'en-US')).toBe('December 13')
    expect(formatNewsDate(item, 'ko-KR')).toBe('12월 13일')
  })
})

describe('compareVersions', () => {
  it('compares the parts as numbers', () => {
    expect(compareVersions('2.0.10', '2.0.9')).toBeGreaterThan(0)
    expect(compareVersions('2.0.3', '2.0.3')).toBe(0)
    expect(compareVersions('1.9.9', '2.0.0')).toBeLessThan(0)
    expect(compareVersions('2.1', '2.0.9')).toBeGreaterThan(0)
    expect(compareVersions('2.0', '2.0.0')).toBe(0)
    expect(compareVersions('2.1.0.1', '2.1.0')).toBeGreaterThan(0)
    expect(compareVersions('2.1.0.1', '2.1.1')).toBeLessThan(0)
  })
})

describe('toNewsState', () => {
  it('an unknown shape is the empty state', () => {
    expect(toNewsState(undefined)).toEqual(EMPTY_NEWS_STATE)
    expect(toNewsState('x')).toEqual(EMPTY_NEWS_STATE)
    expect(toNewsState([])).toEqual(EMPTY_NEWS_STATE)
    expect(toNewsState({ baseline: 3, seen: 'a', toasted: null })).toEqual(EMPTY_NEWS_STATE)
  })

  it('a baseline that is not shaped like a version is unknown, and ids that are not strings are dropped', () => {
    expect(toNewsState({ baseline: 'latest', seen: ['a', 1, null, 'b'] })).toEqual(state({ seen: ['a', 'b'] }))
    expect(toNewsState({ baseline: '2.0.3', used: ['a'] })).toEqual(state({ baseline: '2.0.3', used: ['a'] }))
  })
})

describe('for whom an item is unseen', () => {
  it('nothing is unseen while the baseline is unknown: the quiet side', () => {
    expect(unseenNews(state())).toEqual([])
    expect(toastNews(state())).toBeNull()

    for (const item of NEWS) {
      if (item.spot) {
        expect(spotNews(item.spot, state())).toEqual({ dot: null, tag: null })
      }
    }
  })

  it('only items in releases after the baseline are new, newest first', () => {
    expect(unseenNews(state({ baseline: BEFORE_ALL }))).toEqual([...NEWS])
    expect(unseenNews(state({ baseline: AFTER_ALL }))).toEqual([])

    for (const item of NEWS) {
      // For an install that started at the version carrying the item, it is past news.
      expect(unseenNews(state({ baseline: item.since })).map((news) => news.id)).not.toContain(item.id)
    }
  })

  it('leaves out what was seen', () => {
    const [first, ...rest] = NEWS

    expect(unseenNews(state({ baseline: BEFORE_ALL, seen: [newsAt(0).id] }))).toEqual(rest)
    expect(first).toBe(newsAt(0))
  })

  it('the toast shows the newest item that is unseen and has never appeared: having appeared is not having been seen', () => {
    const [first, second] = [newsAt(0), newsAt(1)]

    expect(toastNews(state({ baseline: BEFORE_ALL }))).toBe(first)
    expect(toastNews(state({ baseline: BEFORE_ALL, toasted: [first.id] }))).toBe(second)
    expect(unseenNews(state({ baseline: BEFORE_ALL, toasted: [first.id] }))).toContain(first)
    expect(toastNews(state({ baseline: BEFORE_ALL, seen: [first.id] }))).toBe(second)
    expect(toastNews(state({ baseline: BEFORE_ALL, toasted: NEWS.map((item) => item.id) }))).toBeNull()
  })

  it('the dot of a spot stays until seen, and `New` stays until used', () => {
    const item = NEWS.find((news) => news.spot !== undefined)
    const spot = item?.spot

    if (item === undefined || spot === undefined) {
      throw new Error('no news with a spot')
    }

    expect(spotNews(spot, state({ baseline: BEFORE_ALL }))).toEqual({ dot: item, tag: item })
    // Read in the popup's news view: the dot goes off and the mark stays.
    expect(spotNews(spot, state({ baseline: BEFORE_ALL, seen: [item.id] }))).toEqual({ dot: null, tag: item })
    expect(spotNews(spot, state({ baseline: BEFORE_ALL, seen: [item.id], used: [item.id] }))).toEqual({
      dot: null,
      tag: null,
    })
    // A new install (started at that version) has neither.
    expect(spotNews(spot, state({ baseline: item.since }))).toEqual({ dot: null, tag: null })
  })
})

describe('storage', () => {
  it('reads the empty state when there is none', async () => {
    expect(await readNewsState()).toEqual(EMPTY_NEWS_STATE)
  })

  it('a new install has the current version as its baseline: it starts without past news', async () => {
    await startNewsBaseline('install', undefined, '2.0.4')

    expect((await readNewsState()).baseline).toBe('2.0.4')
  })

  it('an update has the previous version as its baseline: only what came after it is new', async () => {
    await startNewsBaseline('update', '2.0.3', '2.0.4')

    expect((await readNewsState()).baseline).toBe('2.0.3')
  })

  it('leaves an existing one as it is', async () => {
    await startNewsBaseline('update', '2.0.1', '2.0.4')
    await startNewsBaseline('update', '2.0.4', '2.0.5')
    await startNewsBaseline('install', undefined, '2.0.5')

    expect((await readNewsState()).baseline).toBe('2.0.1')
  })

  it('an update with an unknown previous version, and any other reason, use the current version', async () => {
    await startNewsBaseline('update', undefined, '2.0.4')
    expect((await readNewsState()).baseline).toBe('2.0.4')

    await fakeBrowser.storage.local.clear()
    await startNewsBaseline('chrome_update', '2.0.1', '2.0.4')
    expect((await readNewsState()).baseline).toBe('2.0.4')

    await fakeBrowser.storage.local.clear()
    await startNewsBaseline(null, undefined, '2.0.4')
    expect((await readNewsState()).baseline).toBe('2.0.4')
  })

  it('writes seen, appeared and used separately: used also counts as seen', async () => {
    await startNewsBaseline('update', '2.0.0', '2.0.4')
    await markNewsToasted('a')
    await markNewsSeen(['b', 'c'])
    await markNewsUsed('d')
    await markNewsSeen(['b'])

    expect(await readNewsState()).toEqual({ baseline: '2.0.0', seen: ['b', 'c', 'd'], toasted: ['a'], used: ['d'] })
  })

  it('writing several in a row without waiting does not erase the earlier ones', async () => {
    await Promise.all([markNewsToasted('a'), markNewsSeen(['a']), markNewsUsed('b'), markNewsToasted('c')])

    expect(await readNewsState()).toEqual({ baseline: null, seen: ['a', 'b'], toasted: ['a', 'c'], used: ['b'] })
  })

  it('keeps fields this build does not know', async () => {
    await fakeBrowser.storage.local.set({ [NEWS_KEY]: { baseline: '2.0.3', seen: ['a'], later: { x: 1 } } })
    await markNewsSeen(['b'])

    expect(await stored()).toEqual({ baseline: '2.0.3', seen: ['a', 'b'], toasted: [], used: [], later: { x: 1 } })
  })

  it('does not write when nothing changed', async () => {
    await markNewsSeen(['a'])

    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    await markNewsSeen(['a'])
    await markNewsSeen([])

    expect(set).not.toHaveBeenCalled()
  })

  it('does not throw when it cannot write', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValue(new Error('quota'))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(markNewsSeen(['a'])).resolves.toBeUndefined()
  })

  it('listens to what another screen wrote, and not to other keys', async () => {
    const heard: NewsState[] = []
    const stop = watchNewsState((next) => heard.push(next))

    await fakeBrowser.storage.local.set({ other: 1 })
    await markNewsSeen(['a'])

    expect(heard).toEqual([state({ seen: ['a'] })])

    stop()
    await markNewsSeen(['b'])

    expect(heard).toHaveLength(1)
  })
})

describe('background: the baseline and the toolbar badge', () => {
  const badge = {
    setBadgeText: vi.fn(async (_details: { text: string }) => {}),
    setBadgeBackgroundColor: vi.fn(async (_details: { color: string }) => {}),
    setBadgeTextColor: vi.fn(async (_details: { color: string }) => {}),
  }
  const original = (fakeBrowser as any).action

  function useBadge() {
    badge.setBadgeText.mockClear()
    badge.setBadgeBackgroundColor.mockClear()
    badge.setBadgeTextColor.mockClear()
    ;(fakeBrowser as any).action = badge
  }

  afterEach(() => {
    ;(fakeBrowser as any).action = original
  })

  it('the badge is the number of unseen items', async () => {
    useBadge()
    await fakeBrowser.storage.local.set({ [NEWS_KEY]: { baseline: BEFORE_ALL, seen: [newsAt(0).id] } })

    await syncNewsBadge()

    expect(badge.setBadgeText).toHaveBeenLastCalledWith({ text: String(NEWS.length - 1) })
    expect(badge.setBadgeBackgroundColor).toHaveBeenLastCalledWith({ color: '#1a73e8' })
  })

  it('clears the badge when there is no unseen news', async () => {
    useBadge()
    await fakeBrowser.storage.local.set({ [NEWS_KEY]: { baseline: AFTER_ALL } })

    await syncNewsBadge()

    expect(badge.setBadgeText).toHaveBeenLastCalledWith({ text: '' })
    expect(badge.setBadgeBackgroundColor).not.toHaveBeenCalled()
  })

  it('a new install starts without a badge', async () => {
    useBadge()
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: AFTER_ALL } as any)

    await onNewsInstalled('install', undefined)

    expect((await readNewsState()).baseline).toBe(AFTER_ALL)
    expect(badge.setBadgeText).toHaveBeenLastCalledWith({ text: '' })
  })

  it('after an update the badge shows the number of items since the previous version', async () => {
    useBadge()
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: AFTER_ALL } as any)

    await onNewsInstalled('update', BEFORE_ALL)

    expect((await readNewsState()).baseline).toBe(BEFORE_ALL)
    expect(badge.setBadgeText).toHaveBeenLastCalledWith({ text: String(NEWS.length) })
  })

  it('waking up without a record starts at the current version, and an existing record is kept', async () => {
    useBadge()
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '2.0.4' } as any)

    await onNewsStartup()
    expect((await readNewsState()).baseline).toBe('2.0.4')

    await fakeBrowser.storage.local.set({ [NEWS_KEY]: { baseline: '2.0.1' } })
    await onNewsStartup()
    expect((await readNewsState()).baseline).toBe('2.0.1')
  })

  it('does not throw when the badge API is missing or throws', async () => {
    ;(fakeBrowser as any).action = undefined
    await expect(syncNewsBadge()).resolves.toBeUndefined()

    vi.spyOn(console, 'log').mockImplementation(() => {})
    ;(fakeBrowser as any).action = {
      setBadgeText: async () => {
        throw new Error('no action')
      },
      setBadgeBackgroundColor: async () => {},
    }
    await expect(syncNewsBadge()).resolves.toBeUndefined()
  })

  it('updates the badge only when the news key changed', () => {
    expect(touchesNews({ [NEWS_KEY]: {} }, 'local')).toBe(true)
    expect(touchesNews({ [NEWS_KEY]: {} }, 'sync')).toBe(false)
    expect(touchesNews({ displayOptions: {} }, 'local')).toBe(false)
  })
})
