/** @vitest-environment happy-dom */
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExportButton } from '../entrypoints/app.content/ui/ExportButton'

// A characterization test. The DOM that ExportButton renders is a contract read by the Tier 2 harness
// (scripts/console-export.mjs, scripts/console-export-probe.mjs): `button.primary.export`, `.dropdown button.secondary`
// and its label text, and the title of the wrapper. This pins that shape so that work on the component cannot silently
// break only the harness.
//
// The appearance cannot be seen here. The colors, the corners rounded on each half, and whether `.open` / `.up` really
// show the menu and open it upward all depend on style.scss and the console's CSS variables, and happy-dom does not
// compute styles. This only looks at classes being added and removed, and at the flip decision.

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

  // Put on the prototype by the togglePopover test. happy-dom does not have it to begin with, so deleting it restores
  // the original state.
  delete (HTMLElement.prototype as any).togglePopover
})

function render(element: ReactElement) {
  act(() => {
    root.render(element)
  })
}

function query<T extends Element = HTMLElement>(selector: string): T {
  const found = container.querySelector<T>(selector)

  if (!found) {
    throw new Error(`no element for ${selector}`)
  }

  return found
}

function click(selector: string) {
  const target = query(selector)

  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function menuLabels() {
  return Array.from(container.querySelectorAll('.dropdown button.secondary')).map((button) => button.textContent)
}

// React works out onMouseEnter/onMouseLeave from relatedTarget in mouseover/mouseout pairs. Without relatedTarget, it
// counts as coming in from outside (window) and leaving to the outside.
function hoverMore() {
  act(() => {
    query('.more').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
}

function unhoverMore() {
  act(() => {
    query('.more').dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  })
}

/**
 * happy-dom has no layout, so getBoundingClientRect is all 0. This sets the rects of the more button and the menu and
 * the viewport size, only what is needed for positioning and the flip decision. The more button always spans 464~500
 * horizontally and the viewport is 1200 wide, so right is 700.
 */
function layout({
  moreTop,
  moreBottom,
  menuHeight,
  viewportHeight,
}: {
  moreTop: number
  moreBottom: number
  menuHeight: number
  viewportHeight: number
}) {
  const rect = (top: number, bottom: number, left: number, right: number) =>
    ({ top, bottom, left, right, height: bottom - top, width: right - left, x: left, y: top }) as DOMRect

  vi.spyOn(query('.more'), 'getBoundingClientRect').mockReturnValue(rect(moreTop, moreBottom, 464, 500))
  vi.spyOn(query('.dropdown-wrapper'), 'getBoundingClientRect').mockReturnValue(rect(0, menuHeight, 0, 134))
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(viewportHeight)
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200)
}

function menuStyle() {
  const { top, right, bottom } = query('.dropdown-wrapper').style

  return { top, right, bottom }
}

const noop = () => {}

describe('ExportButton: the DOM contract read by the harness', () => {
  it('the left half is button.primary.export and holds an icon span and a text span, in that order', () => {
    render(<ExportButton label="Export" title="Powered by Firexport" onClick={noop} menu={[]} />)

    const button = query<HTMLButtonElement>('.wrapper > button.primary.export')

    expect(button.type).toBe('button')
    expect(Array.from(button.children).map((child) => child.className)).toEqual(['icon', 'text'])
    expect(query('.wrapper > button.primary.export > .icon > svg')).toBeTruthy()
    expect(query('.wrapper > button.primary.export > .text').textContent).toBe('Export')
  })

  it('the title of the wrapper becomes the attribute as is, and without it there is no attribute at all', () => {
    render(<ExportButton label="Export" title="Powered by Firexport Pro" onClick={noop} menu={[]} />)

    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport Pro')

    render(<ExportButton label="Export" onClick={noop} menu={[]} />)

    expect(query('.wrapper').hasAttribute('title')).toBe(false)
  })

  it('the right half is div.primary.more, and the menu goes into its .dropdown in order as button.secondary', () => {
    render(
      <ExportButton
        label="Export"
        onClick={noop}
        menu={[
          { key: 'export-csv', label: 'Export to CSV', onClick: noop },
          { key: 'export-json', label: 'Export to JSON', onClick: noop },
          { key: 'upgrade', label: '🚀 Upgrade', onClick: noop },
        ]}
      />,
    )

    const more = query('.wrapper > div.primary.more')

    expect(more.getAttribute('role')).toBe('group')
    expect(more.getAttribute('aria-label')).toBe('More export actions')
    expect(query('.wrapper > div.primary.more > .icon > svg')).toBeTruthy()
    expect(query('.wrapper > div.primary.more > .dropdown-wrapper > .dropdown')).toBeTruthy()

    expect(menuLabels()).toEqual(['Export to CSV', 'Export to JSON', '🚀 Upgrade'])

    for (const button of container.querySelectorAll<HTMLButtonElement>('.dropdown button.secondary')) {
      expect(button.type).toBe('button')
    }
  })

  it('.dropdown is rendered even when the menu is empty, with nothing inside', () => {
    render(<ExportButton label="Export" onClick={noop} menu={[]} />)

    expect(query('.dropdown').children.length).toBe(0)
  })

  it('clicking the left half calls onClick, and clicking a menu item calls only the onClick of that item', () => {
    const onClick = vi.fn()
    const onCsv = vi.fn()
    const onJson = vi.fn()

    render(
      <ExportButton
        label="Export"
        onClick={onClick}
        menu={[
          { key: 'export-csv', label: 'Export to CSV', onClick: onCsv },
          { key: 'export-json', label: 'Export to JSON', onClick: onJson },
        ]}
      />,
    )

    click('button.primary.export')

    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onCsv).not.toHaveBeenCalled()
    expect(onJson).not.toHaveBeenCalled()

    const json = Array.from(container.querySelectorAll('.dropdown button.secondary')).find(
      (button) => button.textContent === 'Export to JSON',
    )

    expect(json).toBeTruthy()

    act(() => {
      json?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(onJson).toHaveBeenCalledTimes(1)
    expect(onCsv).not.toHaveBeenCalled()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('draws the given icon in the icon slot instead of the default export arrow', () => {
    render(<ExportButton icon={<i data-testid="custom" />} label="Export" onClick={noop} menu={[]} />)

    const slot = query('button.primary.export > .icon')

    expect(slot.querySelector('svg')).toBeNull()
    expect(slot.querySelector('[data-testid="custom"]')).toBeTruthy()
  })
})

describe('ExportButton: tags and dividers (export settings, 2026-09-23)', () => {
  // This is a regression test. Export settings that are turned on appear as tags next to `Export to CSV` and
  // `Export to JSON`. **Without tags, the button must hold only the label text**, because the Tier 2 harness and the
  // menu label tests find items by textContent. The preflight counts `.tag[data-option]` by name and does not click in
  // a browser where settings are turned on.
  function renderMenu(tags: Array<{ key: string; label: string }> = []) {
    render(
      <ExportButton
        label="Export"
        onClick={noop}
        menu={[
          { key: 'export-csv', label: 'Export to CSV', tags, onClick: noop },
          {
            key: 'export-json',
            label: 'Export to JSON',
            tags: tags.filter((tag) => tag.key === 'documentPath'),
            onClick: noop,
          },
          { key: 'settings', label: 'Settings', startsGroup: true, onClick: noop },
          { key: 'upgrade', label: 'Upgrade', onClick: noop },
        ]}
      />,
    )
  }

  it('without tags the button holds a single text node, the same as the earlier DOM', () => {
    renderMenu()

    const [csv] = Array.from(container.querySelectorAll('.dropdown button.secondary'))

    expect(csv?.childNodes).toHaveLength(1)
    expect(csv?.textContent).toBe('Export to CSV')
    expect(container.querySelector('.tag')).toBeNull()
  })

  it('tags appear in .tags after the label, each with data-option', () => {
    renderMenu([
      { key: 'flattenCsv', label: 'Flatten' },
      { key: 'documentPath', label: 'Path' },
    ])

    const [csv, json] = Array.from(container.querySelectorAll('.dropdown button.secondary'))
    const tagsOf = (button: Element | undefined) =>
      Array.from(button?.querySelectorAll('.tags .tag') ?? []).map((tag) => [
        tag.getAttribute('data-option'),
        tag.textContent,
      ])

    expect(tagsOf(csv)).toEqual([
      ['flattenCsv', 'Flatten'],
      ['documentPath', 'Path'],
    ])
    expect(tagsOf(json)).toEqual([['documentPath', 'Path']])
    expect(csv?.firstChild?.textContent).toBe('Export to CSV')
  })

  it('draws one divider, only above the item with startsGroup', () => {
    renderMenu()

    const kinds = Array.from(query('.dropdown').children).map((child) =>
      child.classList.contains('divider') ? '—' : child.textContent,
    )

    expect(kinds).toEqual(['Export to CSV', 'Export to JSON', '—', 'Settings', 'Upgrade'])
  })

  it('clicking an item with tags still calls its onClick, since the tags are inside the button', () => {
    const onCsv = vi.fn()

    render(
      <ExportButton
        label="Export"
        onClick={noop}
        menu={[
          { key: 'export-csv', label: 'Export to CSV', tags: [{ key: 'documentPath', label: 'Path' }], onClick: onCsv },
        ]}
      />,
    )

    click('.dropdown .tag')

    expect(onCsv).toHaveBeenCalledTimes(1)
  })
})

describe('ExportButton: the plan row (the mark of a paid plan, 2026-10-01)', () => {
  // On a paid plan the label of the left half is the same as on the free one (the former ✨ was removed), and an
  // unclickable gray row takes the place of `🚀 Upgrade` in the free menu. **It is a div, not a button**, because the
  // harness and the app tests find the items to click with `.dropdown button.secondary`. The Tier 2 preflight
  // recognizes the license by `[data-item="plan"]` and does not click (scripts/console-export-probe.mjs).
  it('shows a check icon and text in div.plan with data-item="plan", which is not in the list of clickable items', () => {
    render(
      <ExportButton
        label="Export"
        onClick={noop}
        menu={[
          { key: 'export-csv', label: 'Export to CSV', onClick: noop },
          { key: 'plan', label: 'Firexport Pro', plan: true },
        ]}
      />,
    )

    const plan = query('.dropdown > div.plan[data-item="plan"]')

    expect(plan.textContent).toBe('Firexport Pro')
    expect(query('.dropdown > div.plan > .icon > svg')).toBeTruthy()
    expect(menuLabels()).toEqual(['Export to CSV'])
  })

  it('draws a divider above it with startsGroup, exactly where the upgrade item used to be', () => {
    render(
      <ExportButton
        label="Export"
        onClick={noop}
        menu={[
          { key: 'export-rules', label: 'Export to firestore.rules', onClick: noop },
          { key: 'plan', label: 'Firexport Pro', plan: true, startsGroup: true },
        ]}
      />,
    )

    const kinds = Array.from(query('.dropdown').children).map((child) =>
      child.classList.contains('divider') ? '—' : child.textContent,
    )

    expect(kinds).toEqual(['Export to firestore.rules', '—', 'Firexport Pro'])
  })

  it('clicking it calls nothing, neither the left half nor another item', () => {
    const onClick = vi.fn()
    const onCsv = vi.fn()

    render(
      <ExportButton
        label="Export"
        onClick={onClick}
        menu={[
          { key: 'export-csv', label: 'Export to CSV', onClick: onCsv },
          { key: 'plan', label: 'Firexport Pro', plan: true },
        ]}
      />,
    )

    click('.dropdown .plan')

    expect(onClick).not.toHaveBeenCalled()
    expect(onCsv).not.toHaveBeenCalled()
  })
})

describe('ExportButton: opening and closing the more menu, and the direction it opens in', () => {
  const menu = [
    { key: 'export-csv', label: 'Export to CSV', onClick: noop },
    { key: 'export-json', label: 'Export to JSON', onClick: noop },
  ]

  it('starts closed, gets .open when the mouse enters the more button, and loses it when the mouse leaves', () => {
    render(<ExportButton label="Export" onClick={noop} menu={menu} />)

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(false)

    hoverMore()

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(true)

    unhoverMore()

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(false)
  })

  // Since 2026-11-07, a menu opened by hovering the more button stays open when the mouse moves over to the button
  // area. It closes when the mouse leaves both halves (ui/useHoverMenu.ts).
  it('stays open when the mouse moves to the left half (.open on the more button too), and closes only when it leaves the left half to the outside', () => {
    render(<ExportButton label="Export" onClick={noop} menu={menu} />)

    const main = query('button.primary.export')
    const more = query('.more')

    hoverMore()

    expect(more.classList.contains('open')).toBe(true)

    act(() => {
      more.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: main }))
      main.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: more }))
    })

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(true)
    expect(more.classList.contains('open')).toBe(true)

    // It is still open on coming back to the more button.
    act(() => {
      main.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: more }))
      more.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: main }))
    })

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(true)

    act(() => {
      more.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: main }))
      main.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: more }))
    })
    act(() => {
      main.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(false)
    expect(more.classList.contains('open')).toBe(false)
  })

  it('does not open when only the left half is hovered', () => {
    render(<ExportButton label="Export" onClick={noop} menu={menu} />)

    act(() => {
      query('button.primary.export').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(false)
  })

  it('closes when the mouse leaves the menu to the outside, since in the DOM the menu is inside the more button', () => {
    render(<ExportButton label="Export" onClick={noop} menu={menu} />)

    hoverMore()

    const item = query('.dropdown button.secondary')

    act(() => {
      query('.more').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: item }))
      item.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: query('.more') }))
    })

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(true)

    act(() => {
      item.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(false)
  })

  it('the menu is popover="manual" and follows togglePopover(open) on opening and closing, with the same hook as the dialogs', () => {
    const togglePopover = vi.fn()
    ;(HTMLElement.prototype as any).togglePopover = togglePopover

    render(<ExportButton label="Export" onClick={noop} menu={menu} />)

    const wrapper = query('.dropdown-wrapper')

    expect(wrapper.getAttribute('popover')).toBe('manual')
    expect(togglePopover.mock.calls).toEqual([[false]])

    hoverMore()

    expect(togglePopover.mock.calls).toEqual([[false], [true]])

    unhoverMore()

    expect(togglePopover.mock.calls).toEqual([[false], [true], [false]])
    expect(new Set(togglePopover.mock.contexts)).toEqual(new Set([wrapper]))
  })

  it('opens downward when the menu fits below (no .up), attached below the more button with top', () => {
    render(<ExportButton label="Export" onClick={noop} menu={menu} />)
    layout({ moreTop: 100, moreBottom: 136, menuHeight: 150, viewportHeight: 800 })

    hoverMore()

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(true)
    expect(query('.dropdown-wrapper').classList.contains('up')).toBe(false)
    expect(menuStyle()).toEqual({ top: '136px', right: '700px', bottom: '' })
  })

  it('opens upward when it does not fit below and there is more room above (.up), attached above the more button with bottom', () => {
    render(<ExportButton label="Export" onClick={noop} menu={menu} />)
    layout({ moreTop: 700, moreBottom: 736, menuHeight: 150, viewportHeight: 800 })

    hoverMore()

    expect(query('.dropdown-wrapper').classList.contains('up')).toBe(true)
    expect(menuStyle()).toEqual({ top: '', right: '700px', bottom: '100px' })
  })

  it('stays below when it does not fit below but there is less room above, picking the larger side', () => {
    render(<ExportButton label="Export" onClick={noop} menu={menu} />)
    layout({ moreTop: 20, moreBottom: 56, menuHeight: 150, viewportHeight: 100 })

    hoverMore()

    expect(query('.dropdown-wrapper').classList.contains('up')).toBe(false)
  })

  it('measures the direction again each time it opens, and .up goes away together when it closes', () => {
    render(<ExportButton label="Export" onClick={noop} menu={menu} />)
    layout({ moreTop: 700, moreBottom: 736, menuHeight: 150, viewportHeight: 800 })

    hoverMore()

    expect(query('.dropdown-wrapper').classList.contains('up')).toBe(true)

    unhoverMore()

    expect(query('.dropdown-wrapper').classList.contains('up')).toBe(false)

    // Hovered again after scrolling has moved the more button up.
    layout({ moreTop: 100, moreBottom: 136, menuHeight: 150, viewportHeight: 800 })

    hoverMore()

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(true)
    expect(query('.dropdown-wrapper').classList.contains('up')).toBe(false)
    expect(menuStyle()).toEqual({ top: '136px', right: '700px', bottom: '' })
  })

  it('the menu buttons are in the DOM and el.click() works even while closed, which is how the Tier 2 harness clicks them', () => {
    const onJson = vi.fn()

    render(
      <ExportButton
        label="Export"
        onClick={noop}
        menu={[
          { key: 'export-csv', label: 'Export to CSV', onClick: noop },
          { key: 'export-json', label: 'Export to JSON', onClick: onJson },
        ]}
      />,
    )

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(false)

    const json = Array.from(container.querySelectorAll<HTMLButtonElement>('.dropdown button.secondary')).find(
      (button) => button.textContent === 'Export to JSON',
    )

    act(() => {
      json?.click()
    })

    expect(onJson).toHaveBeenCalledTimes(1)
  })
})

describe('ExportButton: turning off (when the result is empty, 2026-09-25)', () => {
  it('disabledReason makes the left half disabled with that text as the title of the button, and the title of the wrapper stays', () => {
    const onClick = vi.fn()

    render(
      <ExportButton
        label="Export"
        title="Powered by Firexport"
        onClick={onClick}
        disabledReason="No results to export"
        menu={[]}
      />,
    )

    const button = query<HTMLButtonElement>('button.primary.export')

    expect(button.disabled).toBe(true)
    expect(button.getAttribute('title')).toBe('No results to export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport')

    click('button.primary.export')

    expect(onClick).not.toHaveBeenCalled()
  })

  it('without it the button is enabled and has no title attribute, the same as the earlier DOM', () => {
    render(<ExportButton label="Export" title="Powered by Firexport" onClick={noop} menu={[]} />)

    const button = query<HTMLButtonElement>('button.primary.export')

    expect(button.disabled).toBe(false)
    expect(button.hasAttribute('title')).toBe(false)
  })

  it('menu items are turned off one by one: a disabled item does not call onClick, and the other items and the more button stay as they are', () => {
    const onCsv = vi.fn()
    const onSettings = vi.fn()

    render(
      <ExportButton
        label="Export"
        onClick={noop}
        menu={[
          { key: 'export-csv', label: 'Export to CSV', onClick: onCsv, disabled: true },
          { key: 'settings', label: 'Settings', onClick: onSettings, startsGroup: true },
        ]}
      />,
    )

    const [csv, settings] = Array.from(container.querySelectorAll<HTMLButtonElement>('.dropdown button.secondary'))

    expect(csv?.disabled).toBe(true)
    expect(settings?.disabled).toBe(false)

    act(() => {
      csv?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      settings?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(onCsv).not.toHaveBeenCalled()
    expect(onSettings).toHaveBeenCalledTimes(1)

    hoverMore()

    expect(query('.dropdown-wrapper').classList.contains('open')).toBe(true)
  })
})
