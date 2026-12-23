import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'

import { trackUiView } from '../views'
import { InfoIcon } from './icons'
import { useTopLayer } from './useTopLayer'

// The **shell of the badge and card** that appear next to Export after an export (2026-09-30). It is shared by the
// Firestore card (ui/ExportNotice.tsx: the cells of a basic file that differ from the original) and the indexes card
// (indexes/TableFileNotice.tsx: the basic file is a copy of the console's table). The two cards must work **the same
// way** (decided 2026-09-30), so opening and closing, placement, hiding and tracking live in one place. What differs
// per surface is only the text of the badge, the title and body of the card, and the text of the buttons. The behavior
// below was settled inside ExportNotice on 2026-09-21 to 28 and was **moved here unchanged**.
//
// **When it appears.** For as long as the caller renders it: the caller renders it when an export ends with something
// to say, and removes it when the next export starts. The badge (`.notice-badge`) appears next to Export, and the card
// opens **only when the mouse is over the badge** (decided 2026-09-21: it does not open by itself). 'Hide until next
// export' in the card removes the badge **for this export only**. It is not saved, so the badge appears again if the
// next export has something to say. `exportKey` is that "one export": when it changes, what was hidden, opened and
// counted is all reset.
//
// **Hover.** It works like the More menu (ExportButton): mouseenter/mouseleave on `.diff-notice`, which wraps the badge
// and the card. Even in the top layer the card's place in the DOM is inside it, so no mouseleave fires while the mouse
// moves from the badge to the card. The gap between the two is filled by the padding of the card's outer box
// (`.export-notice`, transparent), the same role as the margin of `.dropdown-wrapper` and `.dropdown` in the menu. If
// that gap were empty, the card would close the moment the mouse crossed it.
//
// **Placement.** Like the More menu, the card goes into the top layer (useTopLayer) and is placed by the badge's
// viewport coordinates: the console's mat-mdc-tab-body-content is overflow: hidden, so an absolute card in place would
// be clipped (see the header comment of ExportButton.tsx). The console can scroll while the card is open, so it is
// measured again. The badge is on the left of the result panel's header, which is often near the bottom of the
// viewport: if the card does not fit below, it opens upward. **If it fits on neither side, it is only as tall as the
// room on the chosen side and scrolls inside** (placeNoticeCard, 2026-09-28). Before that there was only
// `max-height: calc(100vh - 24px)` on `.card`, so it simply grew up to the height of the viewport. In the real console
// (1440×900, `fx_types`, three kinds) the badge was at y 436 to 464 and the card was 454.5px tall, so it did not fit
// into 436px either above or below: opened upward, its first line (the title) was cut off at y −26.5, and opened
// downward, it overflowed by 26px.
//
// **Tracking.** `ui_view` (`export_notice`) is sent once per export, when the card first opens: it opens on hover, so
// counting every pass of the mouse would inflate the events (the same reason as for the More menu). **Both cards send
// the same value** (2026-09-30, by design: no new value is created). `$current_url` tells which screen the card is on
// (`/data` for Firestore, `/indexes` for indexes).
//
// The class names (`.diff-notice`, `.notice-badge`, `.export-notice`, `.card`, `.title`, `.foot`, `.dismiss`, `.cta`)
// are the names that the rules under `.wrapper` in style.scss and the tests look for. `.diff-notice` is a name that
// comes from the Firestore card, and the indexes card uses the same box.

/**
 * The margin between things (px): between the badge and the card, and between the edge of the viewport and the card.
 */
const GAP = 8

export type NoticePlacement = {
  /** Whether it opens above the badge. */
  up: boolean
  left: number
  /** The top of the outer box when it opens downward. */
  top: number
  /** The bottom of the outer box when it opens upward. */
  bottom: number
  /**
   * The max-height of the visible card (`.card`): the room on the chosen side minus the gap and the margin at the edge
   * of the viewport.
   */
  maxHeight: number
}

/**
 * Which side of the badge the card opens on, and how tall it is. `box` is the **unclipped** size of the outer box
 * (`.export-notice`): it includes the padding that fills the gap (GAP), and it is not the height reduced by an earlier
 * max-height. Measured with the reduced height, the side it was reduced for would keep looking like a fit, and on
 * reopening the card would stay reduced and scroll even though it fits completely on the other side. It is a pure
 * function, so tests call it directly: happy-dom has no layout.
 */
export function placeNoticeCard(
  anchor: { top: number; bottom: number; left: number },
  box: { width: number; height: number },
  viewport: { width: number; height: number },
): NoticePlacement {
  const spaceBelow = viewport.height - anchor.bottom
  const spaceAbove = anchor.top
  // Flips only when it does not fit below (including the edge margin) and there is more room above than below. The same
  // rule as the menu of ExportButton.
  const up = box.height + GAP > spaceBelow && spaceAbove > spaceBelow

  return {
    up,
    // Aligned with the left of the badge, but pulled in so that it does not go past the right of the viewport.
    left: Math.max(GAP, Math.min(anchor.left, viewport.width - box.width - GAP)),
    top: anchor.bottom,
    bottom: viewport.height - anchor.top,
    // The outer box touches the badge, and the card starts beyond its padding (GAP). The other end is GAP inside the
    // edge of the viewport.
    maxHeight: Math.max(0, (up ? spaceAbove : spaceBelow) - 2 * GAP),
  }
}

export function NoticeShell({
  exportKey,
  groupLabel,
  dialogLabel,
  badge,
  warning = false,
  title,
  children,
  hideLabel,
  ctaLabel,
  onUpgrade,
}: {
  /**
   * The export this badge is about: a new value for every export (for Firestore, the summary object of that export).
   * When it changes, what was hidden, opened and counted is reset.
   */
  exportKey: unknown
  /** The name of the box that groups the badge and the card (`role="group"`). */
  groupLabel: string
  /** The name of the card (`role="dialog"`). */
  dialogLabel: string
  /** The text of the badge. */
  badge: string
  /** Whether the badge has the warning color (Firestore: when there are truncated values). */
  warning?: boolean
  /** The first line of the card. */
  title: string
  /** The body of the card, between the title and the row of buttons at the bottom. */
  children: ReactNode
  /** The left button: removes the badge for this export only. */
  hideLabel: string
  /** The text of the right button. */
  ctaLabel: string
  /** The right button. Called after the card is closed: it opens the pricing dialog. */
  onUpgrade: () => void
}) {
  const [isOpen, setIsOpen] = useState(false)
  const [isHidden, setIsHidden] = useState(false)
  const [placement, setPlacement] = useState<NoticePlacement | null>(null)
  const badgeRef = useRef<HTMLDivElement>(null)
  // INFO: The order matters: this hook's layout effect must run before the one below and put the card into the top
  // layer (= give it a display) so that its height can be measured. The same reason as for the menu of ExportButton.
  const cardRef = useTopLayer(isOpen)
  // The visible card (.card). It gets the max-height and scrolls inside when it overflows.
  const surfaceRef = useRef<HTMLDivElement>(null)
  const isViewedRef = useRef(false)

  // INFO: Every export brings a new key. What was hidden, opened and counted in the previous export is all reset.
  // `exportKey` is not read; only the change matters.
  useEffect(() => {
    setIsOpen(false)
    setIsHidden(false)
    isViewedRef.current = false
  }, [exportKey])

  useEffect(() => {
    if (isOpen && !isViewedRef.current) {
      isViewedRef.current = true
      trackUiView('export_notice')
    }
  }, [isOpen])

  useLayoutEffect(() => {
    const badgeEl = badgeRef.current
    const card = cardRef.current
    const surface = surfaceRef.current

    if (!isOpen || !badgeEl || !card || !surface) {
      return
    }

    const place = () => {
      const { width, height } = card.getBoundingClientRect()
      // If an earlier max-height has reduced the card and it is scrolling inside, the hidden part is added so that the
      // unclipped height is measured (placeNoticeCard). The placement stays after closing, so the first measurement on
      // reopening also happens under the last max-height.
      const clipped = surface.scrollHeight - surface.clientHeight

      setPlacement(
        placeNoticeCard(
          badgeEl.getBoundingClientRect(),
          { width, height: height + clipped },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      )
    }

    place()

    // INFO: In the console an inner box scrolls, not the window. scroll does not bubble, so it is received in the
    // capture phase.
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)

    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [isOpen, cardRef])

  if (isHidden) {
    return null
  }

  const opensUpward = isOpen && placement?.up === true
  const cardStyle: CSSProperties | undefined = placement
    ? opensUpward
      ? { left: placement.left, bottom: placement.bottom }
      : { left: placement.left, top: placement.top }
    : undefined

  return (
    <div
      className="diff-notice"
      role="group"
      aria-label={groupLabel}
      onMouseEnter={() => {
        setIsOpen(true)
      }}
      onMouseLeave={() => {
        setIsOpen(false)
      }}
    >
      <div ref={badgeRef} className={`notice-badge${warning ? ' warning' : ''}${isOpen ? ' active' : ''}`}>
        <span className="icon">
          <InfoIcon />
        </span>
        <span className="text">{badge}</span>
      </div>

      {/* title="" keeps the 'Powered by Firexport' tooltip of the outer .wrapper from showing over the card. */}
      <div
        ref={cardRef}
        popover="manual"
        title=""
        className={`export-notice${isOpen ? ' open' : ''}${opensUpward ? ' up' : ''}`}
        style={cardStyle}
      >
        <div
          ref={surfaceRef}
          className="card"
          role="dialog"
          aria-label={dialogLabel}
          style={placement ? { maxHeight: placement.maxHeight } : undefined}
        >
          <div className="title">{title}</div>

          {children}

          <div className="foot">
            <button
              type="button"
              className="dismiss"
              onClick={() => {
                setIsOpen(false)
                setIsHidden(true)
              }}
            >
              {hideLabel}
            </button>
            <button
              type="button"
              className="cta"
              onClick={() => {
                setIsOpen(false)
                onUpgrade()
              }}
            >
              {ctaLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
