import { useLayoutEffect, useRef } from 'react'

// INFO: A hook that raises an element to the top layer with the Popover API when it opens. Put the returned ref on that
// div together with popover="manual". It is used by the two dialogs in UpgradeDialogs.tsx (.overlay / .dimmed), the
// export overlay in firestore/App.tsx (.background), and the more menu of ui/useHoverMenu.ts (.dropdown-wrapper: the
// split buttons of ExportButton and 'Add user').
//
// The overlays are position: fixed, but they are mounted inside the console's mat-tab-body (position: relative +
// z-index: 1, so a stacking context). In there, no z-index is high enough to get above siblings outside that context.
// Measured (2026-09-03, viewport 1077×727): the console's left navigation (pd-navbar, sticky z-index 12) and the right
// rail (fire-m3-sidebar-rail) were drawn **above** the overlay, and an 848px dialog centered in the viewport was cut
// off, going under the navigation at x<256 and under the rail at x>1021. The export overlay was in the same place in
// the same way (measured over CDP the same day), so the navigation and the rail were not dimmed.
//
// The top layer is drawn above every stacking context of the document and its containing block is the viewport, so the
// whole problem goes away. Elements inside a shadow root are raised too. Because it is `manual`, neither a click
// outside nor Esc closes it: opening and closing is still a single state of each surface (the dialog state of
// useUpgrade, isExporting of useFirestoreApp), and this hook only follows that state. The top layer is about the order
// of drawing and does not move the element in the DOM, so it is still found with querySelector on the shadow root. That
// is how the Tier 2 harness looks at '.background.active'.
//
// The menu has one more problem than the overlays: placed below the more button with position: absolute, a menu that
// opens upward is cut off by the console's mat-mdc-tab-body-content (overflow: hidden) (measured 2026-09-03: the top
// edge of that box is 16px above the more button). The top layer escapes the overflow clip too.
//
// Without the Popover API (Chrome<114, Firefox<125, and happy-dom in the tests) the attribute is ignored and the
// element appears in place as fixed, as before. In style.scss, `.overlay.active` / `.dimmed.active` /
// `.background.active` / `.dropdown-wrapper` undo the UA defaults of [popover] (fit-content, margin auto, border,
// padding).
//
// Why useLayoutEffect: ExportButton has to measure the height of the menu in the same commit phase, and a closed menu
// is display:none, so it has a height only **after** it has been raised to the top layer. Layout effects run in
// declaration order before painting, so calling this hook first and measuring in the next effect works. For the
// overlays it makes no difference. (useLayoutEffect is not in WXT's auto-import list, so it is imported from react
// directly.)
export function useTopLayer(open: boolean) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current

    if (!el || typeof el.togglePopover !== 'function') {
      return
    }

    el.togglePopover(open)
  }, [open])

  return ref
}
