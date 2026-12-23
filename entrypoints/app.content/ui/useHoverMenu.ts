import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent, RefObject } from 'react'

import { useTopLayer } from './useTopLayer'

// Opens, closes and positions the more (⋮) menu of a split button (2026-10-26, taken out of ExportButton.tsx. The 'Add
// user' split button in Authentication > Users (auth/addUser/AddUserButton.tsx) uses the same menu). The rules are
// those in the header comment of ExportButton.tsx:
//
// - The menu opens and closes with mouseenter/mouseleave, not CSS :hover. Only the mouseenter of the more button opens
//   it (`open`), and the mouseleave of **the two halves** (the left half `mainRef` and the more button `moreRef`)
//   closes it (`leave`). Moving the mouse to the other half keeps it open; it closes only when the mouse leaves the
//   split button (2026-11-07. Before that, leaving the more button closed it, even when moving to the left half).
//   Hovering only the left half does not open it. In the DOM the menu is inside the more button (the top layer does not
//   change the place in the DOM), so being over the menu is also being inside the more button. While it is open, the
//   caller puts `.open` on the more button to keep the hover look of ⋮ (firestore/style.scss), so that it is visible
//   which button the menu belongs to even when the mouse is on the left half.
// - When it opens, it is raised to the top layer (useTopLayer), the viewport coordinates of the more button are
//   measured, and an inline style places it right below. When it does not fit below and there is more room above, it
//   opens upward (`opensUpward`).
// - The measuring happens in useLayoutEffect. A closed menu is display:none and has no height, so it is measured after
//   useTopLayer has raised it (earlier in the same layout phase). **That is why the order inside this hook matters**:
//   the layout effect of useTopLayer has to run before the one below (React runs the effects of a component in
//   declaration order).

export type HoverMenu = {
  isOpen: boolean
  /** onMouseEnter of the more button. */
  open: () => void
  close: () => void
  /**
   * onMouseLeave of the two halves (the left half and the more button). Does not close when the mouse moves to the
   * other half (or the menu).
   */
  leave: (event: ReactMouseEvent) => void
  /** The left half (the default action). Moving the mouse here while the menu is open does not close it. */
  mainRef: RefObject<HTMLButtonElement | null>
  /** The more button (⋮): the reference for positioning. */
  moreRef: RefObject<HTMLDivElement | null>
  /** The menu (a box with `popover="manual"`), raised to the top layer. */
  menuRef: RefObject<HTMLDivElement | null>
  /** The inline style of the menu (none before it is measured). */
  menuStyle: CSSProperties | undefined
  opensUpward: boolean
}

export function useHoverMenu(): HoverMenu {
  const [isOpen, setIsOpen] = useState(false)
  // Measured again each time it opens. right lines up with the right edge of the more button. Opening downward uses top
  // (the bottom of the more button), opening upward uses bottom (the top of the more button). All are px relative to
  // the viewport (position: fixed).
  const [placement, setPlacement] = useState<{ up: boolean; right: number; top: number; bottom: number } | null>(null)
  const mainRef = useRef<HTMLButtonElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const menuRef = useTopLayer(isOpen)

  useLayoutEffect(() => {
    const more = moreRef.current
    const menuEl = menuRef.current

    if (!isOpen || !more || !menuEl) {
      return
    }

    const anchor = more.getBoundingClientRect()
    const { height } = menuEl.getBoundingClientRect()
    const spaceBelow = window.innerHeight - anchor.bottom

    setPlacement({
      // Flips only when it does not fit below and there is more room above than below. When both are too small, the
      // larger side wins.
      up: height > spaceBelow && anchor.top > spaceBelow,
      right: window.innerWidth - anchor.right,
      top: anchor.bottom,
      bottom: window.innerHeight - anchor.top,
    })
  }, [isOpen, menuRef])

  const opensUpward = isOpen && placement?.up === true
  const menuStyle: CSSProperties | undefined = placement
    ? opensUpward
      ? { right: placement.right, bottom: placement.bottom }
      : { right: placement.right, top: placement.top }
    : undefined

  return {
    isOpen,
    open: () => {
      setIsOpen(true)
    },
    close: () => {
      setIsOpen(false)
    },
    leave: (event) => {
      // In React's mouseleave, relatedTarget is where the mouse went (null for outside the window). If that is inside
      // either half, the mouse is still on the split button.
      const to = event.relatedTarget

      if (to instanceof Node && (mainRef.current?.contains(to) || moreRef.current?.contains(to))) {
        return
      }

      setIsOpen(false)
    },
    mainRef,
    moreRef,
    menuRef,
    menuStyle,
    opensUpward,
  }
}
