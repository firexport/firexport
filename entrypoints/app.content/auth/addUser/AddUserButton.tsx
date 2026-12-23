import { useEffect, useRef } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import { openImportDialog } from '../../import/dialogHost'
import { Feature } from '../../ui/Feature'
import { MoreIcon } from '../../ui/icons'
import { useHoverMenu } from '../../ui/useHoverMenu'
import { allowInProject } from '../../plan/projectPlan'
import { isUserGesture } from '../../ui/userGesture'
import { trackConsoleTool, trackUiView } from '../../views'
import { usersPageProject } from '../usersProject'
import { clickConsoleAddUser, useConsoleAddUser } from './consoleButton'
import { openAddUserDialog } from './dialogHost'

// The 'Add user' split button of Authentication > Users (2026-10-26: it replaces the console's button with ours, which
// has options. The text is the same as the console's, the options are Basic, Advanced and Several at once, and the
// button's default action is the console's action). The gate (`ensureAuthAddUser` in auth/checkAndRender.tsx) attaches
// it in a closed shadow root **right before** the console's 'Add user' slot and hides the console's slot.
//
// It is the same split button as Export (ExportButton.tsx: the left half is the default action, and hovering ⋮ in the
// right half opens the menu, ui/useHoverMenu.ts). So the row is `[Add user | ⋮] [Export | ⋮] (import) (refresh)`. **It
// does not use Export's classes (`button.primary.export`)**, because the Tier 2 harness finds Export by them. The text
// of the left half is **the text of the console's button as is** (consoleButton.ts, in the console's language).
//
// - **Basic** (the left half and the first menu item): presses the hidden console button. The console's inline form
//   (email and password) opens. If the console disabled the button, both are disabled.
// - **Advanced**: the advanced add user dialog (AddUserDialog.tsx). **Several at once**: the Authentication import
//   dialog (import/ImportDialog.tsx), and the **only way into** that dialog (the import icon to the right of Export was
//   removed on 2026-10-26, by design). Both open with the project of the console URL at that moment
//   (auth/usersProject.ts). These dialogs write with the user's IAM permissions, so they accept **only what a person
//   clicked** (`isUserGesture`, even in a closed shadow root).
// - The click and auxclick of these buttons do not bubble on, so that they do not reach listeners the console has on
//   the row (an ancestor), the same rule as the import icon. The click on the console button made by the default action
//   belongs to the console, so it bubbles as usual.
// - Analytics: one `auth_add_user_menu` of `ui_view` when the menu first opens (once per mount, the same rule as the
//   Export menu), and `auth_add_user` of `console_tool` for each choice (`stage: choose`, with `choice` and `from`:
//   `button` for the left half, `menu` for the menu). The project and account are not sent (other than what background
//   adds to every console event).

type Choice = 'basic' | 'advanced' | 'bulk'

/**
 * Keeps clicks on the buttons from bubbling to the row (an ancestor in the console): the same rule as the import icon.
 */
function stop(event: ReactMouseEvent) {
  event.stopPropagation()
}

export function AddUserButton() {
  const t = useMessages()
  const texts = t.authAddUser
  const consoleButton = useConsoleAddUser()
  const hoverMenu = useHoverMenu()
  // The left half: where focus returns when a dialog closes, and where the mouse can move from the open menu without
  // closing it (ui/useHoverMenu.ts).
  const mainRef = hoverMenu.mainRef
  const isMenuViewedRef = useRef(false)

  useEffect(() => {
    if (hoverMenu.isOpen && !isMenuViewedRef.current) {
      isMenuViewedRef.current = true
      trackUiView('auth_add_user_menu')
    }
  }, [hoverMenu.isOpen])

  const chosen = (choice: Choice, from: 'button' | 'menu') => {
    trackConsoleTool('auth_add_user', { screen: 'auth_users', stage: 'choose', choice, from })
  }

  const basic = (from: 'button' | 'menu') => {
    hoverMenu.close()

    if (clickConsoleAddUser()) {
      chosen('basic', from)
    }
  }

  const openModal = (event: ReactMouseEvent<HTMLButtonElement>, choice: 'advanced' | 'bulk') => {
    event.stopPropagation()
    hoverMenu.close()

    if (!isUserGesture(event)) {
      return
    }

    // INFO: Active project (2026-12-13, plan/projectPlan.ts): when a free user chooses one of these in another project,
    // the pricing dialog opens instead of the chosen one. Basic (the console's own form) is not blocked.
    if (!allowInProject(choice === 'advanced' ? 'auth_add_user' : 'auth_import')) {
      return
    }

    const projectId = usersPageProject()

    if (projectId === null) {
      return
    }

    const opened =
      choice === 'advanced'
        ? openAddUserDialog({ projectId }, mainRef.current)
        : openImportDialog({ kind: 'auth', projectId }, mainRef.current)

    opened
      .then((isOpened) => {
        if (isOpened) {
          chosen(choice, 'menu')
        }
      })
      .catch((e) => console.log(e))
  }

  return (
    <div className="wrapper add-user">
      <button
        ref={mainRef}
        type="button"
        className="primary add-user"
        disabled={consoleButton.disabled}
        title={consoleButton.disabled ? texts.consoleDisabled : undefined}
        onClick={(event) => {
          event.stopPropagation()
          basic('button')
        }}
        onAuxClick={stop}
        onMouseLeave={hoverMenu.leave}
      >
        <span className="text">{consoleButton.label ?? texts.button}</span>
      </button>

      <div
        ref={hoverMenu.moreRef}
        className={`primary more${hoverMenu.isOpen ? ' open' : ''}`}
        role="group"
        aria-label={texts.moreActions}
        onMouseEnter={hoverMenu.open}
        onMouseLeave={hoverMenu.leave}
      >
        <span className="icon">
          <MoreIcon />
        </span>

        <div
          ref={hoverMenu.menuRef}
          popover="manual"
          className={`dropdown-wrapper${hoverMenu.isOpen ? ' open' : ''}${hoverMenu.opensUpward ? ' up' : ''}`}
          style={hoverMenu.menuStyle}
        >
          <div className="dropdown add-user-menu">
            <button
              type="button"
              className="secondary"
              data-item="basic"
              disabled={consoleButton.disabled}
              title={consoleButton.disabled ? texts.consoleDisabled : undefined}
              onClick={(event) => {
                event.stopPropagation()
                basic('menu')
              }}
              onAuxClick={stop}
            >
              <span className="add-user-option">{texts.options.basic.title}</span>
              <span className="add-user-option-hint">{texts.options.basic.hint}</span>
            </button>
            <Feature id="auth/users/add-user-advanced">
              <button
                type="button"
                className="secondary"
                data-item="advanced"
                aria-haspopup="dialog"
                onClick={(event) => {
                  openModal(event, 'advanced')
                }}
                onAuxClick={stop}
              >
                <span className="add-user-option">{texts.options.advanced.title}</span>
                <span className="add-user-option-hint">{texts.options.advanced.hint}</span>
              </button>
            </Feature>
            <Feature id="auth/users/add-user-bulk">
              <button
                type="button"
                className="secondary"
                data-item="bulk"
                aria-haspopup="dialog"
                onClick={(event) => {
                  openModal(event, 'bulk')
                }}
                onAuxClick={stop}
              >
                <span className="add-user-option">{texts.options.bulk.title}</span>
                <span className="add-user-option-hint">{texts.options.bulk.hint}</span>
              </button>
            </Feature>
          </div>
        </div>
      </div>
    </div>
  )
}
