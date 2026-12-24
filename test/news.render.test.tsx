/** @vitest-environment happy-dom */
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  EMPTY_NEWS_STATE,
  NEWS,
  NEWS_KEY,
  newsHref,
  readNewsState,
  spotNews,
  toastNews,
  unseenNews,
} from '../utils/news'
import type { NewsItem, NewsSpot, NewsState } from '../utils/news'
import { resetNewsStateForTest, startNewsState } from '../utils/newsStore'
import { en } from '../utils/i18n/messages/en'
import { flushAsync } from './helpers/firestoreApp'

// **This is a regression test.** The three places where news appears (2026-12-13, utils/news.ts): the line in the
// completion toast and the news toast after an export (ui/DoneToast.tsx, newsToast.tsx), the dot on buttons and `New`
// (ui/NewsMark.tsx), and the line in the popup with the news view (popup/NewsView.tsx).
// It pins that without unseen news **nothing changes** (toasts, buttons and popup are as before); that the news in a
// toast appears once per item and having appeared does not count as seen; that `View`, a button with a dot, and the
// news view mark it as seen; that `New` stays until the feature is used; that the toast does not disappear while the
// mouse is over `View`; and that links open in a new tab.
//
// What cannot be seen here: the appearance (happy-dom does not compute layout or color; the two lines of the toast, the
// position of the dot and the popup's height are checked in the development browser), a real shadow root and top layer,
// and the picture of the toolbar badge.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
  flushReadMeter: vi.fn(async () => {}),
  currentReadMeterSessionId: vi.fn(() => 'session'),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

vi.mock('../entrypoints/app.content/firestore/readMeter', () => ({
  flushReadMeter: mocks.flushReadMeter,
  currentReadMeterSessionId: mocks.currentReadMeterSessionId,
}))

const { DONE_TOAST_MS, DoneToast, NewsToast, afterToast, useDoneToast } = await import(
  '../entrypoints/app.content/ui/DoneToast'
)
const { NEWS_TOAST_HOST_NAME, setNewsToastContext, showExportNewsToast } = await import(
  '../entrypoints/app.content/newsToast'
)
const { QuickQuestion } = await import('../entrypoints/app.content/firestore/quickQuery/QuickQuestion')
const { resetQuestionForTest, setQuestionText } = await import(
  '../entrypoints/app.content/firestore/quickQuery/questionStore'
)
const { ReadMeterTab } = await import('../entrypoints/app.content/firestore/ReadMeterTab')
const { App } = await import('../entrypoints/popup/App')

/** A baseline that makes the whole list new. */
const BEFORE_ALL = '0.0.1'
/** A baseline with nothing new: a user who has just installed. */
const AFTER_ALL = '999.0.0'

type Track = { event: string; props: { [key: string]: unknown } }

/** The item at `index` in the list. If there is none, the test is wrong. */
function newsAt(index: number): NewsItem {
  const item = NEWS.at(index)

  if (item === undefined) {
    throw new Error(`no news at ${index}`)
  }

  return item
}

/** The news of that spot. If it was dropped from the list, fix the 'in-place marks' group of this file. */
function newsOf(spot: NewsSpot): NewsItem {
  const item = NEWS.find((news) => news.spot === spot)

  if (item === undefined) {
    throw new Error(`no news at ${spot}`)
  }

  return item
}

/** The news that would appear in a toast in the state stored now. */
async function nextToastNews(): Promise<NewsItem> {
  const item = toastNews(await readNewsState())

  if (item === null) {
    throw new Error('no news to toast')
  }

  return item
}

let root: Root
let container: HTMLDivElement
let tracks: Track[]

function stubBackground() {
  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    if (message?.type === 'track') {
      tracks.push({ event: message.data.event, props: message.data.props })
    }

    sendResponse(message?.type === 'openReadMeter' ? { data: { opened: true }, error: null } : { data: null })
    return true
  })
}

/**
 * Stores the state and makes the screen's store read it, which is what the console tab's entry point (index.ts) does in
 * `main`.
 */
async function given(state: Partial<NewsState>) {
  await fakeBrowser.storage.local.set({ [NEWS_KEY]: { ...EMPTY_NEWS_STATE, ...state } })
  startNewsState()
  await flushAsync()
}

async function render(element: ReactElement) {
  await act(async () => {
    root.render(element)
  })
  await flushAsync()
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function query<T extends Element = HTMLElement>(selector: string, from: ParentNode = container): T {
  const found = from.querySelector<T>(selector)

  if (!found) {
    throw new Error(`no element for ${selector}`)
  }

  return found
}

function newsTracks() {
  return tracks.filter((track) => track.event === 'ui_view' || track.props.tool === 'news')
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  tracks = []
  resetNewsStateForTest()
  resetQuestionForTest()
  stubBackground()

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  vi.useRealTimers()

  await act(async () => {
    root.unmount()
  })

  container.remove()
  document.querySelector(NEWS_TOAST_HOST_NAME)?.remove()
})

describe('the news line of the completion toast', () => {
  it('without unseen news the toast is as before: no line and no analytics', async () => {
    await given({ baseline: AFTER_ALL })
    await render(<DoneToast text="Imported 3 documents" />)

    const toast = query('.copied-toast.import-done-toast.open')

    expect(toast.querySelector('.news-row')).toBeNull()
    expect(toast.classList.contains('has-news')).toBe(false)
    expect(toast.textContent).toBe('Imported 3 documents·Firexport')
    expect(query('.label', toast).textContent).toBe('Imported 3 documents')
    expect(tracks).toEqual([])
    expect((await readNewsState()).toasted).toEqual([])
  })

  it('has no line while the baseline is not known yet: the quiet side', async () => {
    await render(<DoneToast text="Imported 3 documents" />)

    expect(container.querySelector('.news-row')).toBeNull()
  })

  it('with unseen news the newest one is attached under the toast: a pill, the text, and `View`, which opens a new tab', async () => {
    await given({ baseline: BEFORE_ALL })

    const item = await nextToastNews()

    await render(<DoneToast text="Imported 3 documents" />)

    const toast = query('.copied-toast.import-done-toast.open.has-news')
    const row = query('.news-row', toast)
    const link = query<HTMLAnchorElement>('a.news-view', row)

    expect(query('.label', toast).textContent).toBe('Imported 3 documents')
    expect(query('.news-kind', row).textContent).toBe(en.news.kinds[item.kind])
    expect(query('.news-kind', row).classList.contains(item.kind)).toBe(true)
    expect(query('.news-text', row).textContent).toBe(item.text(en))
    expect(link.textContent).toBe(en.news.view)
    expect(link.getAttribute('href')).toBe(newsHref(item, 'en'))
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener')
  })

  it('having appeared is not having been seen: writes only `toasted` and sends one `ui_view` (news_toast)', async () => {
    await given({ baseline: BEFORE_ALL })

    const item = await nextToastNews()

    await render(<DoneToast text="Saved" />)

    const state = await readNewsState()

    expect(state.toasted).toEqual([item.id])
    expect(state.seen).toEqual([])
    expect(unseenNews(state)).toContain(item)
    expect(newsTracks()).toEqual([
      { event: 'ui_view', props: { ui: 'news_toast', news: item.id, console_lang: '', ui_lang: 'en' } },
    ])
    // Even after it is written, the line stays while that toast is up.
    expect(query('.news-text').textContent).toBe(item.text(en))
  })

  it('appears once per item: the next toast shows the next one, and there is no line once all have appeared', async () => {
    await given({ baseline: BEFORE_ALL, toasted: [newsAt(0).id] })
    await render(<DoneToast text="Saved" />)

    expect(query('.news-text').textContent).toBe(newsAt(1).text(en))

    await render(<DoneToast text={null} />)
    await given({ baseline: BEFORE_ALL, toasted: NEWS.map((item) => item.id) })
    await render(<DoneToast text="Saved again" />)

    expect(container.querySelector('.news-row')).toBeNull()
  })

  it('clicking `View` marks it as seen: one `console_tool` (news, from: toast), and the line stays', async () => {
    await given({ baseline: BEFORE_ALL })

    const item = await nextToastNews()

    await render(<DoneToast text="Saved" />)

    const link = query<HTMLAnchorElement>('a.news-view')

    // Prevents only the default action, so that happy-dom does not try to open a new tab. The click still reaches
    // React.
    link.addEventListener('click', (event) => event.preventDefault())
    click(link)
    await flushAsync()

    expect((await readNewsState()).seen).toEqual([item.id])
    expect(tracks.filter((track) => track.event === 'console_tool')).toEqual([
      { event: 'console_tool', props: { tool: 'news', news: item.id, from: 'toast', console_lang: '', ui_lang: 'en' } },
    ])
    expect(query('.news-text').textContent).toBe(item.text(en))
  })

  it('sets the brightness of the inverse surface as a class: a dark toast (dark) in a light console, a light toast (light) in a dark console', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<DoneToast text="Saved" />)

    expect(query('.copied-toast').classList.contains('dark')).toBe(true)

    await render(<DoneToast text={null} />)
    document.body.classList.add('fire-scheme-dark')

    try {
      await render(<DoneToast text="Saved" />)

      expect(query('.copied-toast').classList.contains('light')).toBe(true)
    } finally {
      document.body.classList.remove('fire-scheme-dark')
    }
  })

  it('a toast with only news (after an export) is one line: the pill, the text, `View`, the logo and the name', async () => {
    const item = newsAt(0)

    await render(<NewsToast item={item} />)

    const toast = query('.copied-toast.import-done-toast.open.news-only')

    expect(toast.querySelector('.label')).toBeNull()
    expect(toast.textContent).toBe(`${en.news.kinds[item.kind]}${item.text(en)}${en.news.view}·Firexport`)
    expect(query<HTMLAnchorElement>('a.news-view', toast).target).toBe('_blank')
  })
})

describe('when the toast is taken down: afterToast', () => {
  function Probe({ done }: { done: { text: string } | null }) {
    return <DoneToast text={useDoneToast(done, false)} />
  }

  it('takes it down after 5 seconds, and does not call back when canceled', () => {
    vi.useFakeTimers()

    const done = vi.fn()
    const cancelled = vi.fn()

    afterToast(done)
    afterToast(cancelled)()
    vi.advanceTimersByTime(DONE_TOAST_MS - 1)

    expect(done).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)

    expect(done).toHaveBeenCalledTimes(1)
    expect(cancelled).not.toHaveBeenCalled()
  })

  it('does not disappear while the mouse is over `View`, and disappears shortly after it leaves', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<Probe done={null} />)

    vi.useFakeTimers()

    await act(async () => {
      root.render(<Probe done={{ text: 'Saved' }} />)
    })

    const link = query<HTMLAnchorElement>('a.news-view')

    act(() => {
      link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    act(() => {
      vi.advanceTimersByTime(DONE_TOAST_MS * 3)
    })

    expect(query('.copied-toast').classList.contains('open')).toBe(true)

    act(() => {
      link.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(query('.copied-toast').classList.contains('open')).toBe(true)

    act(() => {
      vi.advanceTimersByTime(1_000)
    })

    expect(query('.copied-toast').classList.contains('open')).toBe(false)
  })

  it('takes 5 seconds as before when the mouse was never over it', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<Probe done={null} />)

    vi.useFakeTimers()

    await act(async () => {
      root.render(<Probe done={{ text: 'Saved' }} />)
    })

    expect(query('.copied-toast').classList.contains('open')).toBe(true)

    act(() => {
      vi.advanceTimersByTime(DONE_TOAST_MS)
    })

    expect(query('.copied-toast').classList.contains('open')).toBe(false)
  })
})

describe('the news toast after an export: showExportNewsToast', () => {
  /** Stands in for WXT's createShadowRootUi: puts the host at the end of `<body>` without a shadow root. */
  function fakeShadow() {
    mocks.createShadowRootUi.mockReset()
    mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: any) => {
      const shadowHost = document.createElement(options.name)
      const shadowBody = document.createElement('div')
      const ui: any = {
        shadowHost,
        mounted: undefined,
        mount() {
          document.body.append(shadowHost)
          ui.mounted = options.onMount(shadowBody)
        },
        remove() {
          options.onRemove(ui.mounted)
          shadowHost.remove()
        },
      }

      shadowHost.append(shadowBody)

      return ui
    })
  }

  async function exportDone() {
    await act(async () => {
      showExportNewsToast()
    })
    await flushAsync()
  }

  beforeEach(() => {
    fakeShadow()
    setNewsToastContext({ isInvalid: false } as any)
  })

  it('without unseen news nothing appears, and no host is made', async () => {
    await given({ baseline: AFTER_ALL })
    await exportDone()

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    expect(document.querySelector(NEWS_TOAST_HOST_NAME)).toBeNull()
    expect(tracks).toEqual([])
  })

  it('with unseen news the news toast appears at the end of `<body>`, writes `toasted` and sends one `ui_view`', async () => {
    await given({ baseline: BEFORE_ALL })

    const item = await nextToastNews()

    await exportDone()

    const host = query(NEWS_TOAST_HOST_NAME, document)

    expect(document.body.lastElementChild).toBe(host)
    expect(query('.copied-toast.news-only .news-text', host).textContent).toBe(item.text(en))
    expect((await readNewsState()).toasted).toEqual([item.id])
    expect((await readNewsState()).seen).toEqual([])
    expect(newsTracks()).toEqual([
      { event: 'ui_view', props: { ui: 'news_toast', news: item.id, console_lang: '', ui_lang: 'en' } },
    ])
  })

  it('the next export shows the next item, and nothing once all have appeared', async () => {
    await given({ baseline: BEFORE_ALL, toasted: NEWS.slice(0, -1).map((item) => item.id) })
    await exportDone()

    expect(query('.news-text', document).textContent).toBe(newsAt(-1).text(en))

    document.querySelector(NEWS_TOAST_HOST_NAME)?.remove()
    mocks.createShadowRootUi.mockClear()
    await exportDone()

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('does nothing when the context is invalid', async () => {
    await given({ baseline: BEFORE_ALL })
    setNewsToastContext({ isInvalid: true } as any)
    await exportDone()

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    expect((await readNewsState()).toasted).toEqual([])
  })
})

describe('in-place marks: the dot on buttons and `New`', () => {
  const ASK = newsOf('quick-question')
  const USAGE = newsOf('console-usage')

  it('a user who has just installed gets neither the dot nor the mark', async () => {
    await given({ baseline: AFTER_ALL })
    await render(
      <>
        <ReadMeterTab />
        <QuickQuestion place="builder" onAsk={() => {}} />
      </>,
    )

    expect(container.querySelector('.news-dot')).toBeNull()
    expect(container.querySelector('.news-kind')).toBeNull()
  })

  it('Console usage tab: the dot is shown while it is new and disappears on click (seen, console_tool news/spot)', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<ReadMeterTab />)

    const tab = query<HTMLButtonElement>('button.read-meter-tab')

    expect(query('.news-dot', tab).getAttribute('aria-label')).toBe(en.news.unseen)

    click(tab)
    await flushAsync()

    expect(tab.querySelector('.news-dot')).toBeNull()
    expect((await readNewsState()).seen).toEqual([USAGE.id])
    expect(tracks.filter((track) => track.props.tool === 'news')).toEqual([
      { event: 'console_tool', props: { tool: 'news', news: USAGE.id, from: 'spot', console_lang: '', ui_lang: 'en' } },
    ])

    // A button without a dot does not send news events.
    click(tab)
    await flushAsync()

    expect(tracks.filter((track) => track.props.tool === 'news')).toHaveLength(1)
  })

  it('natural language field: `New` is shown before the button while it is new, and disappears after asking once', async () => {
    await given({ baseline: BEFORE_ALL })

    const onAsk = vi.fn()

    await render(<QuickQuestion place="builder" onAsk={onAsk} />)

    const box = query('.quick-question-box')
    const tag = query('.news-kind.feature', box)

    expect(tag.textContent).toBe(en.news.kinds.feature)
    expect(tag.nextElementSibling).toBe(query('.quick-question-send', box))

    act(() => {
      setQuestionText('orders over 100')
    })
    click(query('.quick-question-send', box))
    await flushAsync()

    expect(onAsk).toHaveBeenCalledWith('orders over 100')
    expect(box.querySelector('.news-kind')).toBeNull()
    expect(await readNewsState()).toMatchObject({ seen: [ASK.id], used: [ASK.id] })
  })

  it('after only reading it in the news view the dot goes off and `New` stays', async () => {
    await given({ baseline: BEFORE_ALL, seen: NEWS.map((item) => item.id) })
    await render(
      <>
        <ReadMeterTab />
        <QuickQuestion place="builder" onAsk={() => {}} />
      </>,
    )

    expect(container.querySelector('.news-dot')).toBeNull()
    expect(query('.quick-question-box .news-kind').textContent).toBe(en.news.kinds.feature)
    expect(spotNews('quick-question', await readNewsState()).tag).toBe(ASK)
  })

  it('when another screen (the popup) marks it as seen, the dot goes off without a reload', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<ReadMeterTab />)

    expect(container.querySelector('.news-dot')).not.toBeNull()

    await act(async () => {
      await fakeBrowser.storage.local.set({
        [NEWS_KEY]: { ...EMPTY_NEWS_STATE, baseline: BEFORE_ALL, seen: NEWS.map((item) => item.id) },
      })
    })
    await flushAsync()

    expect(container.querySelector('.news-dot')).toBeNull()
  })
})

describe('popup: the line and the news view', () => {
  it('without unseen news the first screen is as before: no line', async () => {
    await given({ baseline: AFTER_ALL })
    await render(<App />)

    expect(container.querySelector('.news-line')).toBeNull()
    expect(container.querySelector('.brand')).not.toBeNull()
  })

  it('with unseen news one line with the newest item is shown right under the header', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<App />)

    const line = query<HTMLButtonElement>('button.news-line')
    const latest = newsAt(0)

    expect(line.previousElementSibling).toBe(query('header.brand'))
    expect(query('.news-kind', line).textContent).toBe(en.news.kinds[latest.kind])
    expect(query('.text', line).textContent).toBe(latest.text(en))
    // The line being shown does not mean it was seen.
    expect((await readNewsState()).seen).toEqual([])
  })

  it('clicking the line opens the news view: the whole list newest first, a dot on unseen items, links in a new tab', async () => {
    const seenId = newsAt(-1).id

    await given({ baseline: BEFORE_ALL, seen: [seenId] })
    await render(<App />)
    click(query('button.news-line'))
    await flushAsync()

    expect(query('.view-header .title').textContent).toBe(en.news.title)

    const rows = [...container.querySelectorAll<HTMLAnchorElement>('a.news-item')]

    expect(rows.map((row) => row.dataset.news)).toEqual(NEWS.map((item) => item.id))

    for (const [index, row] of rows.entries()) {
      const item = newsAt(index)
      const isFresh = item.id !== seenId

      expect(query('.text', row).textContent).toBe(item.text(en))
      expect(query('.news-kind', row).textContent).toBe(en.news.kinds[item.kind])
      expect(row.getAttribute('href')).toBe(newsHref(item, 'en'))
      expect(row.target).toBe('_blank')
      expect(row.querySelector('.news-dot') !== null, item.id).toBe(isFresh)
      expect(row.classList.contains('unseen'), item.id).toBe(isFresh)
    }

    const changelog = query<HTMLAnchorElement>('a.news-link')

    expect(changelog.getAttribute('href')).toBe('https://firexport.dev/changelog/')
    expect(changelog.target).toBe('_blank')
    // The news view has neither the line of the first screen nor the footer links.
    expect(container.querySelector('.news-line')).toBeNull()
  })

  it('opening the news view marks everything as seen: the dots stay while it is up, and the line is gone after going back', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<App />)
    click(query('button.news-line'))
    await flushAsync()

    expect((await readNewsState()).seen).toEqual(NEWS.map((item) => item.id))
    expect(unseenNews(await readNewsState())).toEqual([])
    expect(container.querySelectorAll('a.news-item .news-dot')).toHaveLength(NEWS.length)

    click(query(`.view-header button[aria-label="${en.common.back}"]`))
    await flushAsync()

    expect(container.querySelector('.news-view')).toBeNull()
    expect(container.querySelector('.news-line')).toBeNull()
  })

  // News can be read in the popup at any time (2026-12-13). The line under the header is shown only when there is
  // unseen news.
  it('the News button in the footer is always shown: it opens the list after everything was seen and for new installs too', async () => {
    await given({ baseline: AFTER_ALL })
    await render(<App />)

    expect(container.querySelector('.news-line')).toBeNull()

    const link = query<HTMLButtonElement>('footer.links button')

    expect(link.textContent).toBe(en.news.title)

    click(link)
    await flushAsync()

    expect(query('.view-header .title').textContent).toBe(en.news.title)

    const rows = [...container.querySelectorAll<HTMLAnchorElement>('a.news-item')]

    expect(rows.map((row) => row.dataset.news)).toEqual(NEWS.map((item) => item.id))
    // There is no new news, so there is no dot and nothing to write.
    expect(container.querySelector('.news-dot')).toBeNull()
    expect((await readNewsState()).seen).toEqual([])

    click(query(`.view-header button[aria-label="${en.common.back}"]`))
    await flushAsync()

    expect(container.querySelector('footer.links')).not.toBeNull()
  })

  it('the News button in the footer opens the same view when there is unseen news too, and everything becomes seen', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<App />)
    click(query('footer.links button'))
    await flushAsync()

    expect(container.querySelectorAll('a.news-item .news-dot')).toHaveLength(NEWS.length)
    expect((await readNewsState()).seen).toEqual(NEWS.map((item) => item.id))
  })

  it('the News button in the footer opens the list even while the baseline is not known yet', async () => {
    await render(<App />)
    click(query('footer.links button'))
    await flushAsync()

    expect(container.querySelectorAll('a.news-item')).toHaveLength(NEWS.length)
    expect(container.querySelector('.news-dot')).toBeNull()
  })

  it('the popup sends no events for news', async () => {
    await given({ baseline: BEFORE_ALL })
    await render(<App />)
    click(query('button.news-line'))
    await flushAsync()

    expect(tracks.filter((track) => track.props.tool === 'news' || track.props.ui === 'news_toast')).toEqual([])
  })
})
