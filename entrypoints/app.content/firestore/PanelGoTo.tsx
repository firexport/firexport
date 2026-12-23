import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { GoToIcon } from '../ui/icons'
import { FirexportBrand } from '../ui/FirexportLogo'
import { useTopLayer } from '../ui/useTopLayer'
import { allowInProject } from '../plan/projectPlan'
import { trackConsoleTool, trackUiView } from '../views'
import { consoleHref } from '../consoleLocation'
import { listingByCollection, subscribeToListings } from './documentList'
import { buildDocumentUrl, closestListPanel, openDocumentInList } from './panelList'
import { collectionKeyOf, readDatabasePrefix } from './util'

// 'Go to document', which sits in the **collection header** of the Panel view.
//
// ## It is a go-to control, not a search
//
// **This is a place to type an ID you know and go there, not a place to look through the collection** (decided
// 2026-09-23). It was first built as 'find', a magnifier with a result list, but that shape lies: typing a document the
// console has not loaded yet **does not show it in the list, yet pressing Enter goes there.** When a screen with no
// results disagrees with an action that does get there, the user reads it as "there is no such document".
//
// So it has this shape now.
//  - The main part is **the input and Enter**. It goes to exactly what was typed, whether or not it is in the list.
//  - What is below is a **preview**, not 'search results'. It only shows similar IDs among those the console has loaded
//    so far, and even when empty it does not say "there is none" (it says "Enter goes there as typed").
//  - The icon is not a magnifier either. A magnifier promises "you can search here", and that promise cannot be kept.
//
// ## It does not overlap with what the console already has
//
// This header already has the console's own filter button (`f7e-document-filter`). Opened on 2026-09-23, it turned out
// to **filter by field** ("Filter by field": it builds a condition and sort and runs the query again). The console has
// no way to go straight to a document ID (39 votes on SO). Ours does not run a query.
//
// ## Where the preview values come from: we do not call Firestore
//
// The console loads the list of document IDs every time a collection is opened
// (`documents/{collection}?mask.fieldPaths=_none_`, measured in the header comment of documentList.ts). All we have is
// that response, intercepted and remembered.
//
// **Everything that was loaded is shown** (since 2026-09-23). At first it was cut off at eight, but cutting is
// especially bad in this control: the user cannot tell whether something missing here is 'a document the console has
// not loaded yet' (a real limit) or 'a document we did not draw' (our own doing). Instead, only the list scrolls, so
// that the box does not go off the screen.

/**
 * However tall the screen is, the box does not grow beyond this. It must not become something that covers the console.
 */
const MAX_POP_PX = 560
/** The margin left below and to the left of the box. */
const VIEWPORT_MARGIN_PX = 16
/** Box width. It must equal `.goto-pop` in style.scss for the placement to come out right. */
const POP_WIDTH_PX = 268

export function PanelGoTo({ collectionPath, collectionId }: { collectionPath: string; collectionId: string }) {
  const t = useMessages()
  const [isOpen, setIsOpen] = useState(false)
  const [term, setTerm] = useState('')

  const wrapperRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const popRef = useTopLayer(isOpen)
  const [placement, setPlacement] = useState<{ right: number; top: number; maxPx: number } | null>(null)

  // The preview list **arrives after we are mounted**: the console draws the panel header before the response comes.
  // Reading it only once would leave it empty forever (seen in the real console on 2026-09-23).
  const collectionKey = collectionKeyOf(readDatabasePrefix(new URL(consoleHref())), collectionPath) ?? ''
  const readListing = useCallback(() => listingByCollection[collectionKey], [collectionKey])
  const listing = useSyncExternalStore(subscribeToListings, readListing, readListing)

  useEffect(() => {
    trackPanelGoToView()
  }, [])

  useLayoutEffect(() => {
    const button = buttonRef.current

    if (!isOpen || !button) {
      return
    }

    const anchor = button.getBoundingClientRect()
    const top = anchor.bottom + 6

    // The whole list is drawn, and the remaining height is set on **the whole box**. What overflows scrolls inside the
    // list.
    //
    // The point is that the height is set on the box, not on the list. At first the list was given a computed
    // 'remaining height − the other parts', with 'the other parts' estimated at 105px. **It was really 124px, so the
    // box went 3px past the viewport** (measured 2026-09-23, 300 rows of `fx_bulk_1k`). With the limit on the box, that
    // number is not needed: the list takes the space left over as a flex item, and there is no estimate left to get
    // wrong.
    //
    // This control sits in the panel header, which is always near the top of the screen, so it opens only downward.
    // There is no branch that flips it upward (unlike the more menu).
    //
    // The right edge is aligned to the button. If the button is close to the left edge of the window (in a narrow
    // window, 375px in the onboarding demo of 2026-09-29, the box was cut off by 147px on the left), the box moves
    // right until its left edge is inside the margin (`VIEWPORT_MARGIN_PX`).
    setPlacement({
      right: Math.max(
        0,
        Math.min(window.innerWidth - anchor.right, window.innerWidth - POP_WIDTH_PX - VIEWPORT_MARGIN_PX),
      ),
      top,
      maxPx: Math.min(MAX_POP_PX, Math.max(0, window.innerHeight - top - VIEWPORT_MARGIN_PX)),
    })

    inputRef.current?.focus()
  }, [isOpen])

  // **A press outside closes it.** The console's own filter menu works this way (the backdrop of the cdk overlay), and
  // closing only when the icon is pressed again would be the odd one out on this screen (since 2026-09-23).
  //
  // This looks at `composedPath()`. The popup is in the top layer, so **neither its DOM position nor coordinates can
  // tell inside from outside**, and since we are in a shadow root, the `event.target` seen from document is turned back
  // into the host (retargeting). composedPath crosses that boundary and gives every node the event really passed
  // through.
  //
  // 'Ours' is **two** things: the wrapping `.panel-goto` (both the icon and the popup are inside it) and, in a shadow
  // root, its host. The first also works when mounted without a shadow root (the test harness), and the second also
  // works when the shadow root is closed and the path is cut off at the host. Either one makes it ours.
  //
  // It listens in the capture phase because the console may stop the event in its own listener. And it is
  // `pointerdown`, not `click`: most of the console's controls react to pointerdown, so waiting for click would let the
  // screen underneath change first with our popup still open.
  useEffect(() => {
    if (!isOpen) {
      return
    }

    const wrapper = wrapperRef.current
    const root = wrapper?.getRootNode()
    const host = root instanceof ShadowRoot ? root.host : null

    const onPointerDown = (event: Event) => {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : []

      if ((wrapper && path.includes(wrapper)) || (host && path.includes(host))) {
        return
      }

      setIsOpen(false)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false)
      }
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [isOpen])

  // **It is not cut off.** Everything that was loaded is drawn, and it scrolls when it overflows (the header comment
  // above).
  const preview = useMemo(() => {
    const ids = listing?.ids ?? []
    const needle = term.trim().toLowerCase()

    return needle ? ids.filter((id) => id.toLowerCase().includes(needle)) : ids
  }, [listing, term])

  const go = (documentId: string) => {
    setIsOpen(false)
    setTerm('')

    const url = new URL(consoleHref())
    // INFO: List items are looked up **only inside the panel this control sits in** (2026-10-06). There are several
    // lists on the screen, so looking in the whole page would press the same ID in another panel (the header comment of
    // openDocumentInList in panelList.ts). That panel is found from our host: inside a shadow root by going up from its
    // host, otherwise (the test harness) from the wrapper itself.
    const wrapper = wrapperRef.current
    const rootNode = wrapper?.getRootNode()
    const panel = closestListPanel(rootNode instanceof ShadowRoot ? rootNode.host : wrapper)
    const ids = listing?.ids ?? []

    openDocumentInList({
      list: panel,
      scroller: panel?.querySelector<HTMLElement>('.cdk-virtual-scrollable') ?? null,
      index: ids.indexOf(documentId),
      collectionPath,
      documentId,
      href: buildDocumentUrl(url, collectionPath, documentId),
    })
      .then((outcome) => {
        // **What was typed is not sent**: a document ID is user data. Only which way it went is counted.
        trackConsoleTool('doc_jump', { outcome, screen: 'firestore_panel' })
      })
      .catch((e) => console.log(e))
  }

  const popStyle: CSSProperties | undefined = placement
    ? { right: placement.right, top: placement.top, maxHeight: placement.maxPx }
    : undefined

  // The number loaded is always shown. While filtering, it also says **how many of how many**. Otherwise there would be
  // a `(23)` with three rows below it, and it would be unclear what the number counts.
  const loadedCount = listing ? `${listing.ids.length}${listing.hasMore ? '+' : ''}` : null
  const previewTitle =
    loadedCount === null
      ? t.panelGoTo.loaded
      : term.trim()
        ? t.panelGoTo.loadedOf(preview.length, loadedCount)
        : t.panelGoTo.loadedCount(loadedCount)

  return (
    <div ref={wrapperRef} className="panel-goto">
      <button
        ref={buttonRef}
        type="button"
        className={`panel-goto-button${isOpen ? ' on' : ''}`}
        title={t.panelGoTo.button(collectionId)}
        aria-label={t.panelGoTo.button(collectionId)}
        aria-haspopup="true"
        aria-expanded={isOpen}
        onClick={(event) => {
          // INFO: Stops the bubbling: this header is a click target of the console itself (measured in
          // PanelDocCopy.tsx).
          event.stopPropagation()

          // INFO: Active project (2026-12-13, plan/projectPlan.ts): when a free user tries to open this in another
          // project, the pricing dialog opens. Closing is not blocked.
          if (!isOpen && !allowInProject('doc_jump')) {
            return
          }

          setIsOpen((wasOpen) => !wasOpen)
        }}
      >
        <span className="icon">
          <GoToIcon />
        </span>
      </button>

      <div
        ref={popRef}
        popover="manual"
        className={`goto-pop${isOpen ? ' open' : ''}`}
        style={popStyle}
        aria-hidden={!isOpen}
        onClick={(event) => {
          event.stopPropagation()
        }}
      >
        {/* **Makes clear whose box this is** (since 2026-09-23). This box opens in the same place and shape as the
            console's own menus, so without a mark it reads as part of Firebase, the same reason that the copy notice
            carries the logo and the name.
            The logo is the same extension asset as there, with one shared component (ui/FirexportLogo.tsx; the
            display settings can hide it). */}
        <div className="brand">
          <FirexportBrand size={14} />
          <span className="title">{t.panelGoTo.title}</span>
        </div>

        <input
          ref={inputRef}
          type="text"
          className="term"
          placeholder={t.panelGoTo.placeholder}
          value={term}
          tabIndex={isOpen ? 0 : -1}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setTerm(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setIsOpen(false)
              return
            }

            if (event.key !== 'Enter') {
              return
            }

            // INFO: Enter opens **exactly the text that was typed**. It goes there even if it is not in the preview:
            // documents the console has not loaded yet (past the 300th) are the point of this control (panelList.ts).
            const typed = term.trim()

            if (typed) {
              go(typed)
            }
          }}
        />

        {/* This one line separates 'go to' from 'search'. It says up front that you can go there even when the
            preview is empty. */}
        <div className="go-hint">{t.panelGoTo.enterHint}</div>

        <div className="preview-title">{previewTitle}</div>

        <div className="preview">
          {preview.length === 0 ? (
            <div className="empty">{listing ? t.panelGoTo.noMatch : t.panelGoTo.openToPreview}</div>
          ) : (
            preview.map((id) => (
              <button
                key={id}
                type="button"
                className="result"
                tabIndex={isOpen ? 0 : -1}
                onClick={(event) => {
                  event.stopPropagation()
                  go(id)
                }}
              >
                {id}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * `ui_view` (`panel_goto`) fires **once per tab.** The reason is the same as for `panel_doc`: this control is mounted
 * again every time a collection is pressed, and there are several when the path is deep, so firing on each mount would
 * make the event count the user's click count (`trackPanelDocView` in PanelDocCopy.tsx).
 */
let isViewTracked = false

export function trackPanelGoToView() {
  if (isViewTracked) {
    return
  }

  isViewTracked = true
  trackUiView('panel_goto')
}
