/** @vitest-environment happy-dom */
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { TableFileNotice } from '../entrypoints/app.content/indexes/TableFileNotice'
import { ExportNotice } from '../entrypoints/app.content/ui/ExportNotice'
import { en } from '../utils/i18n/messages/en'
import { flushAsync } from './helpers/firestoreApp'

// **This is a regression test** (2026-09-30). It pins at the component level that the notice after a basic export of
// Firestore > Indexes (indexes/TableFileNotice.tsx) works **the same way as the card after a Firestore export** (its
// copy is kept separately from `notice.pitch`, which is for Firestore). To work the same way, the two cards share one
// shell (ui/NoticeShell.tsx), which holds opening and closing, placement, hiding and `ui_view`. So this file checks
// that (1) this card draws the nesting of that shell (classes, popover, hover) as it is, (2) the placement arithmetic
// (opening upward, being only as tall as the room on the chosen side) reaches this card too, and (3) it has the same
// nesting as the Firestore card but separate copy.
//
// The behavior once assembled in the app (it appears only after a basic export and never for advanced, it disappears
// when the next export starts, it opens the pricing dialog with `export_notice`) is checked by indexesApp.test.tsx. The
// behavior of the Firestore card is still checked by ui.exportNotice.test.tsx (not a line of that file changed when the
// shell was extracted).
//
// **What this does not prove**: the look and the real position, since happy-dom has neither styles nor layout, and the
// widths of the badge and the button row in the nine languages.

const LANG = { console_lang: '', ui_lang: 'en' }
const COPY = en.indexesExport.notice

/**
 * The GAP of the shell: the gap between the badge and the card, and also the margin at the edge of the viewport (the
 * same value as in ui.exportNotice.test.tsx).
 */
const GAP = 8

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
})

async function render(element: ReactElement) {
  await act(async () => {
    root.render(element)
  })

  await flushAsync()
}

function query<T extends Element = HTMLElement>(selector: string): T {
  const found = container.querySelector<T>(selector)

  if (!found) {
    throw new Error(`no element for ${selector}`)
  }

  return found
}

async function hover() {
  await act(async () => {
    query('.diff-notice').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })

  await flushAsync()
}

async function unhover() {
  await act(async () => {
    query('.diff-notice').dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  })

  await flushAsync()
}

async function click(selector: string) {
  await act(async () => {
    query(selector).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })

  await flushAsync()
}

/** Records track and answers the other messages with a success envelope. */
function stubTrack() {
  const tracks: Array<{ event: string; props: { [key: string]: unknown } }> = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    if (message?.type === 'track') {
      tracks.push({ event: message.data.event, props: message.data.props })
    }

    sendResponse({ data: null })
    return true
  })

  return tracks
}

/**
 * Reduces the nesting of an element to only its classes and roles, to compare whether the two cards are the same shell.
 */
function skeleton(selector: string) {
  const pick = (element: Element) => ({
    className: element.className,
    role: element.getAttribute('role'),
    popover: element.getAttribute('popover'),
    title: element.getAttribute('title'),
  })

  return {
    group: pick(query(selector)),
    badge: pick(query(`${selector} > .notice-badge`)),
    box: pick(query(`${selector} > .export-notice`)),
    card: pick(query(`${selector} > .export-notice > .card`)),
    first: query(`${selector} > .export-notice > .card`).firstElementChild?.className,
    last: query(`${selector} > .export-notice > .card`).lastElementChild?.className,
    foot: Array.from(query(`${selector} .foot`).children).map((child) => `${child.tagName}.${child.className}`),
  }
}

describe('TableFileNotice: the notice after a basic export of indexes', () => {
  it('renders nothing when nothing was exported (null)', async () => {
    stubTrack()

    await render(<TableFileNotice exportKey={null} onUpgrade={vi.fn()} />)

    expect(container.innerHTML).toBe('')
  })

  it('the badge and the card: the badge text, the title, a one-paragraph body, and the hide and upgrade buttons', async () => {
    stubTrack()

    await render(<TableFileNotice exportKey={{}} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').textContent).toBe(COPY.badge)
    expect(query('.notice-badge').className).toBe('notice-badge')
    expect(query('.diff-notice').getAttribute('role')).toBe('group')
    expect(query('.diff-notice').getAttribute('aria-label')).toBe(COPY.badge)
    expect(query('.export-notice .card').getAttribute('role')).toBe('dialog')
    expect(query('.export-notice .card').getAttribute('aria-label')).toBe(COPY.title)
    expect(Array.from(query('.export-notice .card').children).map((child) => child.className)).toEqual([
      'title',
      'body',
      'foot',
    ])
    expect(query('.export-notice .title').textContent).toBe(COPY.title)
    expect(query('.export-notice p.body').textContent).toBe(COPY.body)
    expect(query('.export-notice .dismiss').textContent).toBe(en.notice.hide)
    expect(query('.export-notice .cta').textContent).toBe(COPY.cta)
  })

  it('is the same shell as the Firestore card: the nesting, classes, popover and button row are the same, and only the text inside differs', async () => {
    stubTrack()

    const firestore = document.createElement('div')
    const firestoreRoot = createRoot(firestore)
    container.append(firestore)

    await act(async () => {
      firestoreRoot.render(
        <ExportNotice
          summary={{
            cells: 2,
            groups: [
              { kind: 'timestamp', cells: 2, columns: ['at'], example: { column: 'at', basic: 'x', advanced: 'y' } },
            ],
          }}
          onUpgrade={vi.fn()}
        />,
      )
    })

    const indexes = document.createElement('div')
    const indexesRoot = createRoot(indexes)
    container.append(indexes)

    await act(async () => {
      indexesRoot.render(<TableFileNotice exportKey={{}} onUpgrade={vi.fn()} />)
    })

    firestore.id = 'firestore'
    indexes.id = 'indexes'

    expect(skeleton('#indexes > .diff-notice')).toEqual(skeleton('#firestore > .diff-notice'))
    // The copy is separate: it does not use Firestore's pitch or button text.
    expect(indexes.textContent).not.toContain(en.notice.pitch)
    expect(indexes.textContent).not.toContain(en.notice.cta)
    expect(firestore.textContent).not.toContain(COPY.body)
    // Only the hide button has the same text (the existing one is reused).
    expect(indexes.querySelector('.dismiss')?.textContent).toBe(firestore.querySelector('.dismiss')?.textContent)

    await act(async () => {
      firestoreRoot.unmount()
      indexesRoot.unmount()
    })
  })

  it('does not open by itself: opens and closes on hover, and ui_view (export_notice) is sent once per export', async () => {
    const tracks = stubTrack()
    const first = {}

    await render(<TableFileNotice exportKey={first} onUpgrade={vi.fn()} />)
    expect(query('.export-notice').classList.contains('open')).toBe(false)
    expect(tracks).toEqual([])

    await hover()
    expect(query('.export-notice').classList.contains('open')).toBe(true)
    expect(query('.notice-badge').classList.contains('active')).toBe(true)

    await unhover()
    expect(query('.export-notice').classList.contains('open')).toBe(false)

    await hover()
    // Rendering the same export again (the parent re-rendered) does not count any more.
    await render(<TableFileNotice exportKey={first} onUpgrade={vi.fn()} />)
    await unhover()
    await hover()

    expect(tracks.map((track) => [track.event, track.props])).toEqual([['ui_view', { ui: 'export_notice', ...LANG }]])

    // The next export: it is a new object.
    await render(<TableFileNotice exportKey={{}} onUpgrade={vi.fn()} />)
    expect(query('.export-notice').classList.contains('open')).toBe(false)
    await hover()

    expect(tracks.map((track) => track.props.ui)).toEqual(['export_notice', 'export_notice'])
  })

  it('hiding removes it for this export only: it stays hidden when the same export is rendered again, and appears again for the next export', async () => {
    stubTrack()
    const set = vi.spyOn(fakeBrowser.storage.local, 'set')
    const first = {}

    await render(<TableFileNotice exportKey={first} onUpgrade={vi.fn()} />)
    await hover()
    await click('.export-notice .dismiss')

    expect(container.innerHTML).toBe('')

    await render(<TableFileNotice exportKey={first} onUpgrade={vi.fn()} />)
    expect(container.innerHTML).toBe('')

    await render(<TableFileNotice exportKey={{}} onUpgrade={vi.fn()} />)
    expect(query('.notice-badge').textContent).toBe(COPY.badge)
    expect(set).not.toHaveBeenCalled()
  })

  it('the button closes the card and calls onUpgrade, and the badge stays', async () => {
    stubTrack()
    const onUpgrade = vi.fn()

    await render(<TableFileNotice exportKey={{}} onUpgrade={onUpgrade} />)
    await hover()
    await click('.export-notice .cta')

    expect(onUpgrade).toHaveBeenCalledTimes(1)
    expect(query('.export-notice').classList.contains('open')).toBe(false)
    expect(container.querySelector('.notice-badge')).not.toBeNull()
  })

  describe('placement: the same arithmetic (placeNoticeCard) reaches this card too', () => {
    let saved: { width: number; height: number }

    beforeEach(() => {
      saved = { width: window.innerWidth, height: window.innerHeight }
    })

    afterEach(() => {
      window.innerWidth = saved.width
      window.innerHeight = saved.height
    })

    /**
     * Puts in sizes in place of the browser: the badge is at `top` and 28px tall, and the card is `natural` tall
     * including its border.
     */
    function stubLayout(natural: number, top: number) {
      const surface = query('.export-notice .card')
      const rect = (y: number, left: number, width: number, height: number) =>
        ({ top: y, bottom: y + height, left, right: left + width, width, height, x: left, y }) as DOMRect

      query('.notice-badge').getBoundingClientRect = () => rect(top, 900, 180, 28)
      query('.export-notice').getBoundingClientRect = () => rect(0, 0, 460, natural + GAP)
      Object.defineProperty(surface, 'scrollHeight', { configurable: true, get: () => natural - 2 })
      Object.defineProperty(surface, 'clientHeight', { configurable: true, get: () => natural - 2 })
    }

    it('the action row of the indexes card is near the top of the screen: opens downward and aligns with the left of the badge', async () => {
      stubTrack()
      window.innerWidth = 1440
      window.innerHeight = 900

      await render(<TableFileNotice exportKey={{}} onUpgrade={vi.fn()} />)
      stubLayout(170, 280)
      await hover()

      expect(query('.export-notice').classList.contains('up')).toBe(false)
      expect(query('.export-notice').style.top).toBe('308px')
      expect(query('.export-notice').style.left).toBe('900px')
      expect(query('.export-notice .card').style.maxHeight).toBe(`${900 - 308 - 2 * GAP}px`)
    })

    it('for a badge at the right edge, moves left so as not to go past the viewport, and opens upward when there is not enough room below', async () => {
      stubTrack()
      window.innerWidth = 1200
      window.innerHeight = 400

      await render(<TableFileNotice exportKey={{}} onUpgrade={vi.fn()} />)
      stubLayout(170, 300)
      await hover()

      expect(query('.export-notice').classList.contains('up')).toBe(true)
      expect(query('.export-notice').style.bottom).toBe('100px')
      // 1200 − 460 − 8 = 732, which is to the left of the left edge of the badge (900).
      expect(query('.export-notice').style.left).toBe('732px')
      expect(query('.export-notice .card').style.maxHeight).toBe(`${300 - 2 * GAP}px`)
    })
  })
})
