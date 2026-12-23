/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTopLayer } from '../entrypoints/app.content/ui/useTopLayer'

// Pins the contract of useTopLayer: with the Popover API, it follows open with togglePopover(open) of that element
// (once on mount and once on every change), and without it, it does nothing.
//
// What cannot be seen here: whether the element really goes to the top layer and is painted over the console's nav and
// rail. happy-dom does not implement the Popover API (which is why the hook has feature detection), and the painting
// order belongs to the browser.
// That can only be seen in the real console.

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

  // Put on the prototype by the second test. happy-dom does not have it to begin with, so deleting it restores the
  // original state.
  delete (HTMLElement.prototype as any).togglePopover
})

function Probe({ open }: { open: boolean }) {
  const ref = useTopLayer(open)

  return <div ref={ref} popover="manual" className={open ? 'active' : ''} />
}

function render(open: boolean) {
  act(() => {
    root.render(<Probe open={open} />)
  })
}

function popoverElement() {
  const found = container.querySelector('[popover]')

  if (!found) {
    throw new Error('no [popover] element')
  }

  return found
}

describe('useTopLayer', () => {
  it('does nothing without the Popover API (happy-dom): the attribute and class stay, so it is shown in place as fixed', () => {
    expect((HTMLElement.prototype as any).togglePopover).toBeUndefined()

    render(true)

    expect(popoverElement().getAttribute('popover')).toBe('manual')
    expect(popoverElement().classList.contains('active')).toBe(true)
  })

  it('with the Popover API it follows open with togglePopover(open) of that element, on mount and on every change', () => {
    const togglePopover = vi.fn()
    ;(HTMLElement.prototype as any).togglePopover = togglePopover

    render(false)

    expect(togglePopover.mock.contexts).toEqual([popoverElement()])
    expect(togglePopover.mock.calls).toEqual([[false]])

    render(true)

    expect(togglePopover.mock.calls).toEqual([[false], [true]])

    render(true)

    // It is not called again when open does not change.
    expect(togglePopover.mock.calls).toEqual([[false], [true]])

    render(false)

    expect(togglePopover.mock.calls).toEqual([[false], [true], [false]])
    expect(new Set(togglePopover.mock.contexts)).toEqual(new Set([popoverElement()]))
  })
})
