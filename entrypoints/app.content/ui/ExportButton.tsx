import { Fragment, useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { trackUiView } from '../views'
import { CheckIcon, ExportIcon, MoreIcon } from './icons'
import { useHoverMenu } from './useHoverMenu'

/** One row of the more menu: either an item to press or the sign of a paid plan. */
export type ExportMenuItem = ExportMenuAction | ExportMenuPlan

/** An item to press. */
export type ExportMenuAction = {
  /**
   * The name of the item, output as `data-item` (2026-09-27). **It is the contract by which the Tier 2 harness finds
   * items** (`[data-item="export-json"]` in scripts/console-export-probe.mjs). The label text changes with the
   * console's language, so it is no longer the contract. Must be unique within the menu.
   */
  key: string
  label: string
  onClick: () => void
  /**
   * Short tags next to the label (2026-09-23: the export settings that are on, utils/exportOptions.ts). `key` is output
   * as `data-option`. The Tier 2 preflight counts those and does not press anything in a browser where settings are on.
   * **Without tags, the button holds only the label text, as before**: the harness and the menu label tests find items
   * by `textContent`.
   */
  tags?: Array<{ key: string; label: string }>
  /**
   * Draws a line above this item. Visually separates the items that produce a file from the others (settings, upgrade).
   */
  startsGroup?: boolean
  /**
   * Cannot be pressed (2026-09-25: the items that produce a file, when the result is empty). Gets the `disabled`
   * attribute.
   */
  disabled?: boolean
}

/**
 * The sign of a paid plan (decided 2026-10-01). A **gray row that cannot be pressed** (check icon + plan name), shown
 * where `🚀 Upgrade` is in the free menu. Before that, ✨ was added after the label of the left half, but it was removed
 * because only the emoji stood out inside the console. Now the button is the same as on the free plan, and the plan is
 * visible only when the menu is open. It is a div, not a button, so the harness and tests that find items with
 * `.dropdown button.secondary` do not pick it up. The Tier 2 preflight recognizes the license by `data-item="plan"`
 * (scripts/console-export-probe.mjs; this sign does not depend on the language).
 */
export type ExportMenuPlan = {
  key: 'plan'
  label: string
  plan: true
  startsGroup?: boolean
}

// The Export control. The left half is the default action (icon + text), and hovering the more button (⋮) in the right
// half opens the menu. The Firestore query view is its first use, and the exports of other surfaces to come use it as
// is: only the label, the action and the menu items differ by surface, and the look must be the same.
//
// **The DOM structure and the class names are the contract of the Tier 2 harness (scripts/console-export.mjs).** It
// reads `button.primary.export`, `.dropdown button.secondary` with its `data-item`, and the wrapper's title. If you
// change them, fix the harness in the same commit. **The label text is not part of the contract** (2026-09-27): it
// follows the console's language (utils/i18n). test/ui.exportButton.test.tsx pins this contract. The menu is always in
// the DOM even when closed: the harness presses the buttons in it with el.click(), without hovering.
//
// The styles are the `.wrapper` block of firestore/style.scss. Every shadow root this content script creates gets the
// same stylesheet (cssInjectionMode: 'ui'), so it looks the same whichever surface it is mounted on. The more button is
// a div, not a button: that file writes its styles by tag name, as `button.primary, div.primary`.
//
// The menu opens and closes with mouseenter/mouseleave, not with CSS :hover (`.dropdown-wrapper.open`). Entering the
// more button opens it, and it closes only on leaving both halves, so moving to the left half while it is open keeps it
// open (2026-11-07, ui/useHoverMenu.ts). While it is open the more button also has `.open`, so the hover look of ⋮
// stays. When it opens, it is raised to the top layer with the same hook as the dialogs (useTopLayer), the more
// button's viewport coordinates are measured, and an inline style places it right below. If there is no room for the
// menu below in the viewport and there is more room above, `.up` is added and it opens upward: when the results panel
// in the console was scrolled to the bottom of the screen, a menu opening downward went off screen and could not be
// seen.
//
// Why it is raised to the top layer: attached below the more button with position:absolute, a menu that opens upward is
// cut off by the console's mat-mdc-tab-body-content (overflow: hidden). Measured (2026-09-03), the top edge of that box
// is 16px above the more button, so only a 16px slice of the 154px menu was visible. The top layer escapes both that
// clip and the stacking context entirely (ui/useTopLayer.ts). Its place in the DOM is unchanged, so the mouseleave
// check and the harness's querySelector do not change.
//
// The measuring is done in useLayoutEffect. A closed menu is display:none and has no height, so it is measured after
// useTopLayer (which runs first in the same layout phase) has raised it. Both finish before painting, so it is never
// painted once below and then flipped. Why :hover does not work: whether :hover already applies at the time of
// mouseenter depends on the browser's implementation, so measuring then can give 0. Since 2026-10-26 the opening,
// closing and placing live in ui/useHoverMenu.ts, because the "Add user" split button of Authentication > Users
// (auth/addUser/AddUserButton.tsx) uses the same menu.
//
// **It can be turned off** (2026-09-25: Export is off when the result is empty). Given a `disabledReason`, the left
// half becomes `disabled` and that text becomes the button's title. It is further in than the wrapper's title ('Powered
// by Firexport'), so over the button the reason is shown. Menu items have their own `disabled` (only the items that
// produce a file are turned off; settings and upgrade stay on). The more button (⋮) is not turned off, because items
// that are on remain inside it. The harness sees `disabled` and does not press (status 'disabled' in
// console-export-probe.mjs).
//
// Two `ui_view` events are sent from here (2026-09-17): `export_button` when the button is rendered, and `export_menu`
// when the menu is first opened. **The menu one is sent only once per mount**: it opens on hover, so counting every
// pass of the mouse would multiply the events, and the question is "did they ever see the menu that has Upgrade in it",
// for which once is enough. `$current_url` tells the surface, so the surface is not distinguished here.
export function ExportButton({
  icon = <ExportIcon />,
  label,
  title,
  onClick,
  disabledReason,
  menu,
  aside,
}: {
  /** The icon of the left half. The export arrow if omitted. */
  icon?: ReactNode
  /**
   * The text of the left half. The same whatever the plan (2026-10-01: the `ExportMenuPlan` row of the menu tells the
   * plan). For example 'Export', or its translation in the console's language.
   */
  label: string
  /** The wrapper's title attribute (the tooltip shown on hover). */
  title?: string
  /** When the left half is pressed. */
  onClick: () => void
  /**
   * If given, turns the left half off (`disabled`). This text becomes the button's tooltip and says why it cannot be
   * pressed.
   */
  disabledReason?: string
  /** The items of the more menu. Drawn in this order from top to bottom. `key` must be unique within the menu. */
  menu: ExportMenuItem[]
  /**
   * What is attached to the right of the more button: the badge and card after an export (the shell is
   * ui/NoticeShell.tsx), that is, the cells of Firestore's basic file that differ from the original (ExportNotice) and
   * the notice that the basic file of the indexes is the console's table (indexes/TableFileNotice.tsx, 2026-09-30). It
   * is inside `.wrapper` and would inherit the wrapper's title tooltip, so it sets its own title to cut that off.
   */
  aside?: ReactNode
}) {
  const t = useMessages()
  // Opening, closing and placing are in ui/useHoverMenu.ts (taken out of here on 2026-10-26, because the "Add user"
  // split button shares it).
  const hoverMenu = useHoverMenu()
  const isMenuOpen = hoverMenu.isOpen
  const isMenuViewedRef = useRef(false)

  useEffect(() => {
    trackUiView('export_button')
  }, [])

  useEffect(() => {
    if (isMenuOpen && !isMenuViewedRef.current) {
      isMenuViewedRef.current = true
      trackUiView('export_menu')
    }
  }, [isMenuOpen])

  return (
    <div className="wrapper" title={title}>
      <button
        ref={hoverMenu.mainRef}
        type="button"
        className="primary export"
        onClick={onClick}
        onMouseLeave={hoverMenu.leave}
        disabled={disabledReason !== undefined}
        title={disabledReason}
      >
        <span className="icon">{icon}</span>
        <span className="text">{label}</span>
      </button>

      <div
        ref={hoverMenu.moreRef}
        className={`primary more${isMenuOpen ? ' open' : ''}`}
        role="group"
        aria-label={t.export.moreActions}
        onMouseEnter={hoverMenu.open}
        onMouseLeave={hoverMenu.leave}
      >
        <span className="icon">
          <MoreIcon />
        </span>

        <div
          ref={hoverMenu.menuRef}
          popover="manual"
          className={`dropdown-wrapper${isMenuOpen ? ' open' : ''}${hoverMenu.opensUpward ? ' up' : ''}`}
          style={hoverMenu.menuStyle}
        >
          <div className="dropdown">
            {menu.map((item) => (
              <Fragment key={item.key}>
                {item.startsGroup ? <div className="divider" /> : null}
                {'plan' in item ? (
                  <div className="plan" data-item={item.key}>
                    <span className="icon">
                      <CheckIcon />
                    </span>
                    {item.label}
                  </div>
                ) : (
                  <button
                    type="button"
                    className="secondary"
                    data-item={item.key}
                    onClick={item.onClick}
                    disabled={item.disabled}
                  >
                    {item.label}
                    {item.tags && item.tags.length > 0 ? (
                      <span className="tags">
                        {item.tags.map((tag) => (
                          <span key={tag.key} className="tag" data-option={tag.key}>
                            {tag.label}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </button>
                )}
              </Fragment>
            ))}
          </div>
        </div>
      </div>

      {aside}
    </div>
  )
}
