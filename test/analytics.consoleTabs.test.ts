import { describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { CONSOLE_URL_PATTERN, countConsoleTabs, readConsoleTabs } from '../entrypoints/background/analytics/consoleTabs'

// This is a regression test. It asserts `console_tabs` and `firestore_tabs` of `installed` (2026-09-21) as the correct
// behavior: only console hosts are counted, a tab with firestore in its path is a Firestore tab, and if a tab without a
// url is among them (the url filter of tabs.query was ignored for lack of permission), the result is null, not 0.

const FIRESTORE_DATA = 'https://console.firebase.google.com/project/p/firestore/databases/-default-/data/~2Fusers'
const QUERY_VIEW = `${FIRESTORE_DATA}?view=query-view`
const OVERVIEW = 'https://console.firebase.google.com/project/p/overview'

describe('countConsoleTabs', () => {
  it('counts the console tabs, and separately those with firestore in the path', () => {
    expect(countConsoleTabs([FIRESTORE_DATA, QUERY_VIEW, OVERVIEW])).toEqual({ console_tabs: 3, firestore_tabs: 2 })
  })

  it('both are 0 when there are no tabs', () => {
    expect(countConsoleTabs([])).toEqual({ console_tabs: 0, firestore_tabs: 0 })
  })

  it('does not count hosts other than the console, not even Firestore in the Cloud Console', () => {
    expect(
      countConsoleTabs([
        'https://console.cloud.google.com/firestore/databases/-default-/data/panel',
        'https://firebase.google.com/docs/firestore',
        OVERVIEW,
      ]),
    ).toEqual({ console_tabs: 1, firestore_tabs: 0 })
  })

  it('firestore in the query string or inside another path segment does not make a Firestore tab: it has to be a path segment', () => {
    expect(
      countConsoleTabs([
        'https://console.firebase.google.com/project/firestore-demo/overview',
        'https://console.firebase.google.com/project/p/overview?from=firestore',
      ]),
    ).toEqual({ console_tabs: 2, firestore_tabs: 0 })
  })

  it('the empty url of a loading tab is not the console', () => {
    expect(countConsoleTabs(['', OVERVIEW])).toEqual({ console_tabs: 1, firestore_tabs: 0 })
  })

  it('is null if even one tab has no url: the url filter was ignored and every tab came, so the count cannot be trusted', () => {
    expect(countConsoleTabs([OVERVIEW, undefined])).toBeNull()
  })
})

describe('readConsoleTabs', () => {
  it('asks for tabs with the console URL pattern', async () => {
    const query = vi
      .spyOn(fakeBrowser.tabs, 'query')
      .mockResolvedValue([{ url: FIRESTORE_DATA }, { url: OVERVIEW }] as any)

    await expect(readConsoleTabs()).resolves.toEqual({ console_tabs: 2, firestore_tabs: 1 })
    expect(query).toHaveBeenCalledExactlyOnceWith({ url: CONSOLE_URL_PATTERN })
  })

  it('is null when tabs.query throws: installed goes out without those two keys', async () => {
    vi.spyOn(fakeBrowser.tabs, 'query').mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(readConsoleTabs()).resolves.toBeNull()
  })
})
