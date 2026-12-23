import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'

import { AUTH_TABLE_COLUMNS, toggleAuthTableColumn } from '../../../../utils/authUsersTable'
import type { AuthTableColumn } from '../../../../utils/authUsersTable'
import { useFeatureOn } from '../../../../utils/featureSwitchStore'
import { useMessages } from '../../../../utils/i18n/current'
import { CloudSaveLine } from '../../ui/CloudSaveLine'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { CheckIcon, ColumnsIcon, NarrowIcon, WidenIcon } from '../../ui/icons'
import { useTopLayer } from '../../ui/useTopLayer'
import { trackConsoleTool, trackUiView } from '../../views'
import { revealAuthTableColumn } from './draw'
import {
  isAuthTableExpanded,
  readAuthTableColumns,
  setAuthTableExpanded,
  subscribeAuthTable,
  writeAuthTableColumns,
} from './store'
import { allowInProject, isProjectBlocked, useProjectPlan } from '../../plan/projectPlan'

// The two buttons of the action row in Authentication > Users (since 2026-12-10). They share Export's host and come
// right after Export, before the console's Refresh.
//
// - **Columns**: a click opens a box downward, where the fields that were only on the user details card
//   (utils/authUsersTable.ts) are chosen by checkbox. Chosen columns appear after the table's UID column (draw.ts), are
//   saved on this device, and are saved to the cloud together with the settings of the signed-in account. The end of
//   the box is the sign-in row (the same row as in 'Fields in list' of Panel view). The look, position and closing of
//   the box are the same as that one (firestore/listFields/PanelListFields.tsx: an outside press or Esc closes it). The
//   columns always appear in the order of the list, not in the order they were chosen, so the boxes show a check
//   instead of a number. It does not depend on the plan (same as the card).
// - **Wide view**: each click widens the card to the width of the body and back (draw.ts). It is a toggle, so there is
//   one button: the icon and name change to what it will do now (arrows pointing apart ↔ arrows pointing together,
//   'Widen table' ↔ 'Restore table width'), and it has the primary color while wide. The first version filled the whole
//   screen.

/** However tall the screen is, the box does not grow past this: the same as 'Go to document'. */
const MAX_POP_PX = 560
/** The margin left below and to the left of the box. */
const VIEWPORT_MARGIN_PX = 16
/** Box width. It must equal `.goto-pop` in style.scss for the placement to come out right. */
const POP_WIDTH_PX = 268

export function AuthTableTools() {
  const t = useMessages()
  const [isOpen, setIsOpen] = useState(false)
  const [placement, setPlacement] = useState<{ right: number; top: number; maxPx: number } | null>(null)

  const wrapperRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popRef = useTopLayer(isOpen)

  const columns = useSyncExternalStore(subscribeAuthTable, readAuthTableColumns, readAuthTableColumns)
  const isExpanded = useSyncExternalStore(subscribeAuthTable, isAuthTableExpanded, isAuthTableExpanded)
  // INFO: In a blocked project (2026-12-13: not the active project of Free, plan/projectPlan.ts) the chosen columns are
  // not added to the table (draw.ts). The buttons are shown, and clicking them opens the pricing dialog.
  const isBlocked = isProjectBlocked(useProjectPlan())
  // Each is turned on and off separately (2026-12-20, utils/featureSwitches.ts). While off, the table is the console's
  // own too (draw.ts).
  const isColumnsOn = useFeatureOn('auth/users/auth-columns')
  const isExpandOn = useFeatureOn('auth/users/auth-expand')

  useLayoutEffect(() => {
    const button = buttonRef.current

    if (!isOpen || !button) {
      return
    }

    // INFO: The same placement as 'Fields in list' of Panel view: the right edge is aligned to the button, and the
    // height limits the whole box, so the list scrolls inside it.
    const anchor = button.getBoundingClientRect()
    const top = anchor.bottom + 6

    setPlacement({
      right: Math.max(
        0,
        Math.min(window.innerWidth - anchor.right, window.innerWidth - POP_WIDTH_PX - VIEWPORT_MARGIN_PX),
      ),
      top,
      maxPx: Math.min(MAX_POP_PX, Math.max(0, window.innerHeight - top - VIEWPORT_MARGIN_PX)),
    })
  }, [isOpen])

  // **An outside press closes it**: the same rule as the box of Panel view (it is in the top layer, so composedPath
  // tells inside from outside, with pointerdown in the capture phase). Esc closes it too.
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

  // It was turned off while the box was open: close it, so that it does not come back open when turned on again.
  useEffect(() => {
    if (!isColumnsOn) {
      setIsOpen(false)
    }
  }, [isColumnsOn])

  const toggleColumn = (column: AuthTableColumn) => {
    const next = toggleAuthTableColumn(columns, column)

    // An added column can be outside the table on the right: the next draw scrolls to that column.
    if (next.includes(column)) {
      revealAuthTableColumn(column)
    }

    writeAuthTableColumns(next).catch((e) => console.log(e))
    // Column names are fixed words, so they are sent (they are not user data).
    trackConsoleTool('auth_columns', {
      screen: 'auth_users',
      column,
      shown: next.includes(column),
      count_columns: next.length,
    })
  }

  const popStyle: CSSProperties | undefined = placement
    ? { right: placement.right, top: placement.top, maxHeight: placement.maxPx }
    : undefined

  const expandLabel = isExpanded ? t.authTable.collapse : t.authTable.expand

  return (
    <div ref={wrapperRef} className="auth-table-tools">
      {isColumnsOn ? (
        <button
          ref={buttonRef}
          type="button"
          className={`auth-table-button columns${isOpen ? ' on' : ''}${!isBlocked && columns.length > 0 ? ' active' : ''}`}
          title={t.authTable.columns}
          aria-label={t.authTable.columns}
          aria-haspopup="true"
          aria-expanded={isOpen}
          onClick={(event) => {
            // INFO: Stops bubbling: the action row is a click target of the console itself.
            event.stopPropagation()

            // INFO: Active project (2026-12-13): when a free user tries to open it in another project, the pricing
            // dialog opens. Closing is not blocked.
            if (!isOpen && !allowInProject('auth_columns')) {
              return
            }

            const next = !isOpen

            setIsOpen(next)

            if (next) {
              trackUiView('auth_columns')
            }
          }}
        >
          <span className="icon">
            <ColumnsIcon />
          </span>
        </button>
      ) : null}

      {isExpandOn ? (
        <button
          type="button"
          className={`auth-table-button expand${isExpanded ? ' on' : ''}`}
          title={expandLabel}
          aria-label={expandLabel}
          onClick={(event) => {
            event.stopPropagation()

            // INFO: Active project (2026-12-13): when a free user tries to widen in another project, the pricing dialog
            // opens. Going back is not blocked.
            if (!isExpanded && !allowInProject('auth_table_expand')) {
              return
            }

            const next = !isExpanded

            // The button moves along with the screen, so an open box is closed (its position would lose the button).
            setIsOpen(false)
            setAuthTableExpanded(next)
            trackConsoleTool('auth_table_expand', { screen: 'auth_users', expanded: next })
          }}
        >
          <span className="icon">{isExpanded ? <NarrowIcon /> : <WidenIcon />}</span>
        </button>
      ) : null}

      <div
        ref={popRef}
        popover="manual"
        className={`goto-pop auth-columns-pop${isOpen ? ' open' : ''}`}
        style={popStyle}
        aria-hidden={!isOpen}
        onClick={(event) => {
          event.stopPropagation()
        }}
      >
        {/* Says who put up this box: the same reasoning as the boxes of Panel view. */}
        <div className="brand">
          <FirexportBrand size={14} />
          <span className="title">{t.authTable.columns}</span>
        </div>

        <div className="fields">
          {AUTH_TABLE_COLUMNS.map((column) => {
            const isChecked = columns.includes(column)

            return (
              <label key={column} className={`field${isChecked ? ' checked' : ''}`} data-column={column}>
                <input
                  type="checkbox"
                  className="check"
                  checked={isChecked}
                  tabIndex={isOpen ? 0 : -1}
                  onChange={() => {
                    toggleColumn(column)
                  }}
                />
                <span className="box" aria-hidden="true">
                  {isChecked ? (
                    <span className="icon">
                      <CheckIcon />
                    </span>
                  ) : null}
                </span>
                <span className="name">{t.authUserDetails[column]}</span>
              </label>
            )
          })}
        </div>

        {/* The sign-in row: once signed in, the chosen columns are saved together with that account's settings. */}
        <CloudSaveLine from="auth_columns" />
      </div>
    </div>
  )
}
