/** @vitest-environment happy-dom */
import { act } from 'react'
import { en } from '../utils/i18n/messages/en'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import type { AdvancedDiffGroup, AdvancedDiffSummary } from '../entrypoints/app.content/firestore/advancedDiff'
import {
  describeDiffGroup,
  ExportNotice,
  formatDiffValue,
  isTruncated,
  noticeGroups,
  placeNoticeCard,
} from '../entrypoints/app.content/ui/ExportNotice'
import type { NoticePlacement } from '../entrypoints/app.content/ui/ExportNotice'
import { flushAsync } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// This is a regression test (2026-09-21). The badge and card that tell which cells of a basic file differ from the
// Firestore originals (ui/ExportNotice.tsx).
// The card says where the file differs from the original, so **it must not say anything wrong**: mentioning cells that
// are not counted (`other`), using the plural for a single cell, or drawing a line break that became a space in a way
// that cannot be seen would be an exaggeration or useless. How it opens and closes is also by design (2026-09-21): the
// card opens only on hover and never by itself, and 'Hide until next export' removes the badge only for this export.
// This file asserts both.
//
// happy-dom cannot see the appearance and position (top layer, opening upward, following the scroll), since it has
// neither styles nor layout. Only the position calculation (placeNoticeCard: the card does not leave the viewport,
// 2026-09-28) is a pure function and is called directly, and whether the component calls it with the uncut height is
// checked by setting sizes.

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

async function click(target: Element) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })

  await flushAsync()
}

// React works out onMouseEnter/onMouseLeave from relatedTarget in mouseover/mouseout pairs. Without relatedTarget, it
// counts as coming in from outside (window) and leaving to the outside (the same as in ui.exportButton.test.tsx).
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

function isCardOpen() {
  return query('.export-notice').classList.contains('open')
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

function group(overrides: Partial<AdvancedDiffGroup> & Pick<AdvancedDiffGroup, 'kind'>): AdvancedDiffGroup {
  return {
    cells: 2,
    columns: ['createdAt'],
    example: { column: 'createdAt', basic: 'x', advanced: 'y' },
    ...overrides,
  }
}

const TIMESTAMPS = group({
  kind: 'timestamp',
  cells: 100,
  columns: ['createdAt', 'updatedAt'],
  example: {
    column: 'createdAt',
    basic: '2026년 8월 24일 오후 1시 16분 9초 UTC+9',
    advanced: '2026-08-24T04:16:09Z',
  },
})

const TEXTS = group({
  kind: 'string',
  cells: 1,
  columns: ['memo'],
  example: { column: 'memo', basic: 'line1 line2', advanced: 'line1\nline2' },
})

const REFERENCES = group({
  kind: 'reference',
  cells: 2,
  columns: ['owner'],
  example: {
    column: 'owner',
    basic: '.../fx_basic/b1',
    advanced: 'projects/firexport-test/databases/(default)/documents/fx_basic/b1',
  },
})

function summaryOf(...groups: AdvancedDiffGroup[]): AdvancedDiffSummary {
  let cells = 0

  for (const item of groups) {
    cells += item.cells
  }

  return { cells, groups }
}

describe('describeDiffGroup: what it says for each kind', () => {
  it.each([
    ['timestamp', 2, 'x', { noun: 'dates', predicate: 'were saved as display text' }],
    ['timestamp', 1, 'x', { noun: 'date', predicate: 'was saved as display text' }],
    ['reference', 3, 'x', { noun: 'document paths', predicate: 'were shortened' }],
    ['geopoint', 1, 'x', { noun: 'location', predicate: 'was saved as display text' }],
    ['string', 2, 'x', { noun: 'text values', predicate: 'lost line breaks, tabs, or repeated spaces' }],
    ['blank', 4, '', { noun: 'cells', predicate: 'were saved empty' }],
    // For arrays and maps, the wording depends on whether the basic side was left as text (= could not be read as
    // JSON).
    [
      'array',
      2,
      '[2026년 8월 24일 오후 1시 16분 9초 UTC+9]',
      { noun: 'arrays', predicate: 'were saved as display text' },
    ],
    ['array', 1, ['line1 line2'], { noun: 'array', predicate: 'lost line breaks, tabs, or repeated spaces' }],
    [
      'map',
      2,
      '{"at": 2026년 8월 24일 오후 1시 16분 9초 UTC+9}',
      { noun: 'maps', predicate: 'were saved as display text' },
    ],
    ['map', 2, { memo: 'a b c' }, { noun: 'maps', predicate: 'lost line breaks, tabs, or repeated spaces' }],
  ] as const)('%s × %i (basic %j)', (kind, cells, basic, expected) => {
    expect(describeDiffGroup(en, group({ kind, cells, example: { column: 'c', basic, advanced: 'y' } }))).toEqual(
      expected,
    )
  })
})

describe('formatDiffValue: the example box', () => {
  it('shows text kinds with quotes and escapes, so that a line break that became a space can be seen', () => {
    expect(formatDiffValue(en, 'line1 line2', 'string')).toBe('"line1 line2"')
    expect(formatDiffValue(en, 'line1\nline2', 'string')).toBe('"line1\\nline2"')
    expect(formatDiffValue(en, 'a\tb', 'string')).toBe('"a\\tb"')
  })

  it('shows dates and references as bare text, and objects and arrays as JSON', () => {
    expect(formatDiffValue(en, '2026-08-24T04:16:09Z', 'timestamp')).toBe('2026-08-24T04:16:09Z')
    expect(formatDiffValue(en, { latitude: 37.5, longitude: 127 }, 'geopoint')).toBe(
      '{"latitude":37.5,"longitude":127}',
    )
    expect(formatDiffValue(en, ['2026-08-24T04:16:09Z'], 'array')).toBe('["2026-08-24T04:16:09Z"]')
  })

  it('shows an empty cell as (empty)', () => {
    expect(formatDiffValue(en, '', 'blank')).toBe('(empty)')
  })

  it('cuts long values', () => {
    const text = formatDiffValue(en, '가'.repeat(500), 'timestamp')

    expect(text).toHaveLength(161)
    expect(text.endsWith('…')).toBe(true)
  })
})

describe('noticeGroups', () => {
  it('does not mention other (numbers or booleans that differ), since the comparison itself may be wrong and is not used as evidence', () => {
    const summary = summaryOf(group({ kind: 'other', cells: 9 }), TIMESTAMPS)

    expect(noticeGroups(summary).map((item) => item.kind)).toEqual(['timestamp'])
    expect(noticeGroups(null)).toEqual([])
  })

  it('puts truncated kinds (references) first even with fewer cells, because pushed past the fourth place and out of the card, the warning color of the badge would refer to nothing', () => {
    const summary = summaryOf(TIMESTAMPS, TEXTS, group({ kind: 'geopoint' }), group({ kind: 'array' }), REFERENCES)

    expect(noticeGroups(summary).map((item) => item.kind)).toEqual([
      'reference',
      'timestamp',
      'string',
      'geopoint',
      'array',
    ])
    expect(noticeGroups(summary).map(isTruncated)).toEqual([true, false, false, false, false])
  })
})

/**
 * GAP of the component: the padding of `.export-notice` in style.scss (the gap between badge and card), and also the
 * margin to the viewport edge.
 */
const GAP = 8

/**
 * The top and bottom of the visible card (`.card`) when the browser draws it at that position. `box` is the uncut size
 * of the outer box (padding included), so the card itself is smaller by GAP, and it stops at max-height when it is
 * taller.
 */
function cardExtent(placement: NoticePlacement, box: { height: number }, viewport: { height: number }) {
  const height = Math.min(box.height - GAP, placement.maxHeight)

  if (placement.up) {
    const bottom = viewport.height - placement.bottom - GAP

    return { top: bottom - height, bottom }
  }

  const top = placement.top + GAP

  return { top, bottom: top + height }
}

function anchorAt(top: number, height = 28, left = 300) {
  return { top, bottom: top + height, left }
}

// This is a regression test (2026-09-28). In the real console (`firexport-test` `fx_types`, 1440×900, dev build) the
// badge was at y 436~464 and the card was 454.5px (three kinds), so it did not fit into the 436px on either side. The
// title of the card opened upward was cut off at y −26.5, and opened downward it overflowed by 26px.
// `max-height: calc(100vh - 24px)` of `.card` looked only at the viewport height and not at the room on the chosen
// side.
describe('placeNoticeCard: the card does not leave the viewport', () => {
  const VIEWPORT = { width: 1440, height: 900 }
  // The card of that day, 454.5px + 8px of gap padding.
  const BOX = { width: 460, height: 462.5 }

  it('at the position of that day, when it fits on neither side, it is only as tall as the room on the chosen side and the title is not cut off', () => {
    // The badge slightly below the middle (opens upward), exactly as on that day (both sides are equal, so it opens
    // downward), and slightly above (opens downward).
    for (const [top, up] of [
      [440, true],
      [436, false],
      [430, false],
    ] as const) {
      const placement = placeNoticeCard(anchorAt(top), BOX, VIEWPORT)
      const extent = cardExtent(placement, BOX, VIEWPORT)

      expect(placement.up).toBe(up)
      expect(extent.top).toBeGreaterThanOrEqual(GAP)
      expect(extent.bottom).toBeLessThanOrEqual(VIEWPORT.height - GAP)
      // It does not all fit, so it shrinks and scrolls inside.
      expect(placement.maxHeight).toBeLessThan(BOX.height - GAP)
    }

    const up = placeNoticeCard(anchorAt(440), BOX, VIEWPORT)

    expect(up).toEqual({ up: true, left: 300, top: 468, bottom: 460, maxHeight: 424 })
    expect(cardExtent(up, BOX, VIEWPORT)).toEqual({ top: 8, bottom: 432 })
  })

  it('does not shrink when one side fits: below first, and above when there is not enough room below', () => {
    const below = placeNoticeCard(anchorAt(200), BOX, VIEWPORT)

    expect(below.up).toBe(false)
    expect(below.maxHeight).toBeGreaterThanOrEqual(BOX.height - GAP)

    const above = placeNoticeCard(anchorAt(700), BOX, VIEWPORT)

    expect(above.up).toBe(true)
    expect(above.maxHeight).toBeGreaterThanOrEqual(BOX.height - GAP)
    expect(cardExtent(above, BOX, VIEWPORT).top).toBeGreaterThanOrEqual(GAP)
  })

  it('opens upward even when only the edge margin is missing below, instead of opening downward and scrolling by a few px', () => {
    // Room below = 900 − 628 = 272. The 268 box fits, but not together with the edge margin of 8.
    const placement = placeNoticeCard(anchorAt(600), { width: 460, height: 268 }, VIEWPORT)

    expect(placement.up).toBe(true)
    expect(placement.maxHeight).toBeGreaterThanOrEqual(268 - GAP)
  })

  it('the card stays within the viewport edge margin at any position and height', () => {
    for (const viewport of [VIEWPORT, { width: 1077, height: 727 }, { width: 520, height: 360 }]) {
      for (let top = 0; top + 28 <= viewport.height; top += 7) {
        for (const height of [60, 200, 462.5, 800, 1400]) {
          for (const left of [0, 300, viewport.width - 40]) {
            const box = { width: Math.min(460, viewport.width - 16), height }
            const placement = placeNoticeCard(anchorAt(top, 28, left), box, viewport)
            const extent = cardExtent(placement, box, viewport)

            expect(extent.top).toBeGreaterThanOrEqual(GAP)
            expect(extent.bottom).toBeLessThanOrEqual(viewport.height - GAP)
            expect(placement.left).toBeGreaterThanOrEqual(GAP)
            expect(placement.left + box.width).toBeLessThanOrEqual(viewport.width - GAP)
          }
        }
      }
    }
  })

  describe('the component uses that calculation', () => {
    let saved: { width: number; height: number }

    beforeEach(() => {
      saved = { width: window.innerWidth, height: window.innerHeight }
    })

    afterEach(() => {
      window.innerWidth = saved.width
      window.innerHeight = saved.height
    })

    /**
     * Sets the sizes in place of a browser. The card (`.card`) has the height `natural` including the border and stops
     * at max-height when it is given one. The outer box is that height + the gap padding, scrollHeight is always the
     * uncut content, and clientHeight is what is visible (minus the 1px border on each side).
     */
    function stubLayout(natural: number, badge: () => ReturnType<typeof anchorAt>) {
      const surface = query('.export-notice .card')
      const shown = () => {
        const cap = Number.parseFloat(surface.style.maxHeight)

        return Number.isNaN(cap) ? natural : Math.min(natural, cap)
      }
      const rect = (top: number, left: number, width: number, height: number) =>
        ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top }) as DOMRect

      query('.notice-badge').getBoundingClientRect = () => {
        const { top, bottom, left } = badge()

        return rect(top, left, 120, bottom - top)
      }
      query('.export-notice').getBoundingClientRect = () => rect(0, 0, 460, shown() + GAP)
      Object.defineProperty(surface, 'scrollHeight', { configurable: true, get: () => Math.round(natural - 2) })
      Object.defineProperty(surface, 'clientHeight', { configurable: true, get: () => Math.round(shown() - 2) })
    }

    it('gives the card the max-height of the chosen side on opening, and on reopening measures the uncut height, not the height reduced last time', async () => {
      stubTrack()

      await render(<ExportNotice summary={summaryOf(REFERENCES, TIMESTAMPS, TEXTS)} onUpgrade={vi.fn()} />)

      // The badge is near the top of a small window: opens downward and shrinks to the room below (400 − 178 = 222).
      let badge = anchorAt(150)

      window.innerWidth = 1440
      window.innerHeight = 400
      stubLayout(454.5, () => badge)

      await hover()
      expect(query('.export-notice').classList.contains('up')).toBe(false)
      expect(query('.export-notice').style.top).toBe('178px')
      expect(query('.export-notice .card').style.maxHeight).toBe(`${222 - 2 * GAP}px`)

      await unhover()

      // Opens again after the window has grown and the badge has moved down. It does not fit in the 272 below, and fits
      // completely above (600).
      // Measured with the height under the last max-height (206), it would seem to fit below, so it would open downward
      // and scroll in its reduced size.
      window.innerHeight = 900
      badge = anchorAt(600)

      await hover()
      expect(query('.export-notice').classList.contains('up')).toBe(true)
      expect(query('.export-notice').style.bottom).toBe('300px')
      expect(query('.export-notice .card').style.maxHeight).toBe(`${600 - 2 * GAP}px`)

      // When the console scrolls while it is open and it is measured again, the side stays the same.
      await act(async () => {
        document.dispatchEvent(new Event('scroll'))
      })
      expect(query('.export-notice').classList.contains('up')).toBe(true)
    })
  })
})

describe('ExportNotice', () => {
  it('draws nothing when there is no summary or no kind to mention', async () => {
    stubTrack()

    await render(<ExportNotice summary={null} onUpgrade={vi.fn()} />)
    expect(container.innerHTML).toBe('')

    await render(<ExportNotice summary={summaryOf(group({ kind: 'other' }))} onUpgrade={vi.fn()} />)
    expect(container.innerHTML).toBe('')
  })

  it("shows the number of cells on the badge and, on the card, one sentence per kind and one cell value from the user's own file", async () => {
    stubTrack()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS, TEXTS)} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').textContent).toBe('101 cells differ')
    expect(query('.export-notice .title').textContent).toBe("101 cells in this file don't match Firestore")

    const groups = Array.from(container.querySelectorAll('.export-notice .group'))

    expect(groups.map((item) => item.querySelector('.what')?.textContent)).toEqual([
      '100 dates in createdAt and 1 other column were saved as display text',
      '1 text value in memo lost line breaks, tabs, or repeated spaces',
    ])
    expect(Array.from(groups[1]?.querySelectorAll('dd code') ?? []).map((code) => code.textContent)).toEqual([
      '"line1 line2"',
      '"line1\\nline2"',
    ])
  })

  it('uses the singular for one cell', async () => {
    stubTrack()

    await render(<ExportNotice summary={summaryOf(TEXTS)} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').textContent).toBe('1 cell differs')
    expect(query('.export-notice .title').textContent).toBe("1 cell in this file doesn't match Firestore")
  })

  it('with truncated values (references) only the badge and that kind have the warning color, and the shape and wording stay the same', async () => {
    stubTrack()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS, REFERENCES)} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').className).toBe('notice-badge warning')
    expect(query('.notice-badge').textContent).toBe('102 cells differ')

    const groups = Array.from(container.querySelectorAll('.export-notice .group'))

    expect(groups.map((item) => [item.getAttribute('data-kind'), item.classList.contains('warning')])).toEqual([
      ['reference', true],
      ['timestamp', false],
    ])
    expect(groups[0]?.querySelector('.what')?.textContent).toBe('2 document paths in owner were shortened')

    // Hovering keeps the warning color. Only active is added.
    await hover()
    expect(query('.notice-badge').className).toBe('notice-badge warning active')
  })

  it('has no warning color without truncated values', async () => {
    stubTrack()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS, TEXTS)} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').className).toBe('notice-badge')
    expect(container.querySelectorAll('.export-notice .group.warning')).toHaveLength(0)
  })

  it('with more than three kinds, shortens the fourth and later to one line', async () => {
    stubTrack()

    const summary = summaryOf(
      TIMESTAMPS,
      group({ kind: 'reference' }),
      group({ kind: 'geopoint' }),
      group({ kind: 'blank', example: { column: 'c', basic: '', advanced: 'v' } }),
      TEXTS,
    )

    await render(<ExportNotice summary={summary} onUpgrade={vi.fn()} />)

    expect(container.querySelectorAll('.export-notice .group')).toHaveLength(3)
    expect(query('.more-kinds').textContent).toBe('+ 2 more kinds of differences')
  })

  it('the card cuts off the tooltip of the wrapper (title="") and is a popover that goes to the top layer', async () => {
    stubTrack()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS)} onUpgrade={vi.fn()} />)

    expect(query('.export-notice').getAttribute('title')).toBe('')
    expect(query('.export-notice').getAttribute('popover')).toBe('manual')
  })

  it('does not open by itself: it opens when the mouse is over the badge and closes when it leaves', async () => {
    stubTrack()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS)} onUpgrade={vi.fn()} />)
    expect(isCardOpen()).toBe(false)
    expect(query('.notice-badge').classList.contains('active')).toBe(false)

    await hover()
    expect(isCardOpen()).toBe(true)
    expect(query('.notice-badge').classList.contains('active')).toBe(true)

    await unhover()
    expect(isCardOpen()).toBe(false)
  })

  it('sends ui_view(export_notice) once per export, on the first opening, and once more for the next export', async () => {
    const tracks = stubTrack()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS)} onUpgrade={vi.fn()} />)
    await hover()
    await unhover()
    await hover()

    // The new summary of the next export.
    await render(<ExportNotice summary={summaryOf(TEXTS)} onUpgrade={vi.fn()} />)
    await hover()

    expect(tracks.filter((track) => track.event === 'ui_view').map((track) => track.props)).toEqual([
      { ui: 'export_notice', ...LANG },
      { ui: 'export_notice', ...LANG },
    ])
  })

  it("'Hide until next export' removes the badge and the card, and they appear again if the next export has cells that differ", async () => {
    stubTrack()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS)} onUpgrade={vi.fn()} />)
    await hover()
    await click(query('.export-notice .dismiss'))

    expect(container.innerHTML).toBe('')

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS)} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').textContent).toBe('100 cells differ')
    expect(isCardOpen()).toBe(false)
  })

  it('does not save that it was hidden: nothing is written to storage', async () => {
    stubTrack()
    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS)} onUpgrade={vi.fn()} />)
    await hover()
    await click(query('.export-notice .dismiss'))

    expect(set).not.toHaveBeenCalled()
  })

  it("'Get original values' closes the card and calls onUpgrade, and the badge stays", async () => {
    stubTrack()
    const onUpgrade = vi.fn()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS)} onUpgrade={onUpgrade} />)
    await hover()
    await click(query('.export-notice .cta'))

    expect(onUpgrade).toHaveBeenCalledTimes(1)
    expect(isCardOpen()).toBe(false)
    expect(container.querySelector('.notice-badge')).not.toBeNull()
  })

  it('the badge and the card disappear when the next export starts and the summary becomes null', async () => {
    stubTrack()

    await render(<ExportNotice summary={summaryOf(TIMESTAMPS)} onUpgrade={vi.fn()} />)
    await hover()
    expect(isCardOpen()).toBe(true)

    await render(<ExportNotice summary={null} onUpgrade={vi.fn()} />)
    expect(container.innerHTML).toBe('')
  })
})

// This is a regression test (2026-10-10). The console's result table renders only the first 49 of the page's fields and
// also leaves fields hidden with the column picker out of the DOM, so a basic file does not have those fields at all.
// The same card says that they are missing. It is not a cell with a different form but a whole column that is missing,
// so like references it has the warning color and comes first.
describe('ExportNotice: fields missing because the console does not render them', () => {
  const ELEVEN = Array.from({ length: 11 }, (_, i) => `f${50 + i}`)

  it('is drawn even when there are only missing fields, with the badge, title and button saying so in the warning color', async () => {
    stubTrack()

    await render(<ExportNotice summary={{ ...summaryOf(), hiddenFields: ELEVEN }} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').className).toBe('notice-badge warning')
    expect(query('.notice-badge').textContent).toBe('11 fields missing')
    expect(query('.export-notice .title').textContent).toBe("11 fields aren't in this file")

    const missing = query('.export-notice .group[data-kind="missingFields"]')

    expect(missing.classList.contains('warning')).toBe(true)
    expect(missing.querySelector('.what')?.textContent).toBe(
      "The console table didn't show these fields, so they weren't exported:",
    )
    // Only the first five names are in `<code>`, and the rest is shortened to a number.
    expect(Array.from(missing.querySelectorAll('.fields code')).map((code) => code.textContent)).toEqual([
      'f50',
      'f51',
      'f52',
      'f53',
      'f54',
    ])
    expect(missing.querySelector('.fields')?.textContent).toBe('f50, f51, f52, f53, f54 + 6 more')
    expect(query('.pitch').textContent).toBe('Pro exports every field, with the values stored in Firestore.')
    expect(query('.export-notice .cta').textContent).toBe('Get all fields')
  })

  it('uses the singular for one field, and does not shorten five or fewer', async () => {
    stubTrack()

    await render(<ExportNotice summary={{ ...summaryOf(), hiddenFields: ['score'] }} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').textContent).toBe('1 field missing')
    expect(query('.export-notice .title').textContent).toBe("1 field isn't in this file")
    expect(query('.export-notice .group .what').textContent).toBe(
      "The console table didn't show this field, so it wasn't exported:",
    )
    expect(query('.export-notice .fields').textContent).toBe('score')
  })

  it('together with cells that differ, the missing fields come first and the button is the one for original values', async () => {
    stubTrack()

    await render(
      <ExportNotice summary={{ ...summaryOf(TIMESTAMPS, REFERENCES), hiddenFields: ELEVEN }} onUpgrade={vi.fn()} />,
    )

    expect(query('.notice-badge').textContent).toBe('11 fields missing')
    expect(
      Array.from(container.querySelectorAll('.export-notice .group')).map((item) => item.getAttribute('data-kind')),
    ).toEqual(['missingFields', 'reference', 'timestamp'])
    expect(query('.export-notice .cta').textContent).toBe('Get original values')
  })

  it('without missing fields it is the same as before', async () => {
    stubTrack()

    await render(<ExportNotice summary={{ ...summaryOf(TIMESTAMPS), hiddenFields: [] }} onUpgrade={vi.fn()} />)

    expect(query('.notice-badge').textContent).toBe('100 cells differ')
    expect(container.querySelector('.group[data-kind="missingFields"]')).toBeNull()
    expect(query('.pitch').textContent).toBe('Pro exports the values stored in Firestore.')

    await render(
      <ExportNotice summary={{ ...summaryOf(group({ kind: 'other' })), hiddenFields: [] }} onUpgrade={vi.fn()} />,
    )
    expect(container.innerHTML).toBe('')
  })
})
