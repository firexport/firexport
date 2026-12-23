import type { ContentScriptContext } from '#imports'

import { isFeatureOn } from '../../../../utils/featureSwitchStore'
import { AUTH_MAX_UID_LENGTH, hasGoogleApiPermission } from '../../../../utils/googleApi'
import { getMessages } from '../../../../utils/i18n/current'
import { prependConsoleMenuItem, waitForConsoleMenu } from '../../ui/consoleMenu'
import { allowInProject } from '../../plan/projectPlan'
import { isUserGesture } from '../../ui/userGesture'
import { usersPageProject } from '../usersProject'
import { openEditUserDialog, setEditUserContext } from './dialogHost'
import type { EditUserRequest } from './dialogStore'

// The entry point of editing a user (2026-10-26). It inserts one item into **the console's own ⋮**
// (`View more options`, the row menu) that appears on the right when the mouse is over a row of Authentication > Users.
// The entry point is this menu, not something inside the user details card: the same route as changing a document ID
// (firestore/rename/menu.ts), and the inserting code is the same too (ui/consoleMenu.ts). From 2026-10-24 to 10-26 the
// pencil on the claims field of the user details card opened a dialog that edited only claims; that pencil was removed.
//
// **Measured 2026-10-26** (Chrome 155.0.8059.86, Korean, dark, `firexport-test`, in its own background tab of the
// development browser that was already running, read only):
//   user-table table > tbody > tr > td.cdk-column-actions > edit-account-menu
//     button.mat-mdc-menu-trigger.edit-account-button[data-test-id=edit-account-button][aria-haspopup=menu](aria-label `View more options for ${identifier}`, in the console language)
//     mat-menu[data-test-id=edit-account-menu]
// A DOM `click()` on ⋮ gave the trigger `aria-expanded="true"` and `aria-controls="mat-menu-panel-N"` within 44ms, and
// `div.mat-mdc-menu-panel > div.mat-mdc-menu-content` with that id appeared inside the cdk overlay (together with a
// backdrop). The items are three `button.mat-mdc-menu-item`: `Reset password`, `Disable account`, `Delete account`
// (14px Google Sans, `rgba(255,255,255,.9)`, panel `rgb(33,33,33)`), the same shape as the Firestore row menu measured
// for changing a document ID. A `click()` on the backdrop closed it.
//
// - **It is added only on the rows of the user table on the users page**: only when the current console URL is the
//   users page (auth/usersProject.ts), the ⋮ is inside a row of that table, and the UID cell of that row has the
//   console's shape (` ${UID} `, one space on each side). The UID is the text of that cell (the bridge's cache is not
//   read). The dialog reads that UID from the server and shows the server's email in its header.
// - **Only in builds whose manifest has `identity`** (`hasGoogleApiPermission`, the same switch as for changing a
//   document ID). It does not depend on being connected: the item is always shown, and without a connection the dialog
//   suggests connecting (the same as for changing a document ID).
// - The item is in the console's light DOM, so the page can press it. The dialog opens only on real user input
//   (`isUserGesture`), and at the moment of the press it checks again that the row is still the same user. Opening the
//   dialog is not a write (the dialog reads once after opening, and for a write its save checks for real user input
//   again).

const TRIGGER = 'button.edit-account-button'
const ROW = 'user-table table > tbody > tr'
/** The name of the item we insert (`data-firexport-item`). */
const ITEM_NAME = 'auth-edit-user'

/** Called once by the content script (index.ts). Does nothing when this build has no `identity`. */
export function startEditUserMenu(ctx: ContentScriptContext): void {
  if (!hasGoogleApiPermission()) {
    return
  }

  setEditUserContext(ctx)

  // INFO: capture: we see the event first even if the console's trigger stops it in its own listener. We do not block
  // it, we only look.
  ctx.addEventListener(
    document,
    'click',
    (event) => {
      addMenuItemAfter(event).catch((e) => console.log(e))
    },
    { capture: true },
  )
}

/**
 * The user that the row of that ⋮ would edit: only when this is the users page, the ⋮ is inside a row of the user
 * table, and the UID cell of that row has the console's shape (` ${UID} `). Otherwise null.
 *
 * @internal Exported for tests only.
 */
export function editUserTargetOf(trigger: Element): EditUserRequest | null {
  const projectId = usersPageProject()
  const row = trigger.closest(ROW)
  const label = row?.querySelector(':scope > td.cdk-column-uid')?.textContent

  // INFO: The text of the cell is exactly `' ' + UID + ' '` (measured). In any other shape the UID is unknown. Only one
  // space on each side is stripped (a UID can be any text).
  if (
    projectId === null ||
    typeof label !== 'string' ||
    label.length < 3 ||
    !label.startsWith(' ') ||
    !label.endsWith(' ') ||
    label.length - 2 > AUTH_MAX_UID_LENGTH
  ) {
    return null
  }

  const identifier = row?.querySelector(':scope > td.cdk-column-identifier .identifier-text')?.textContent?.trim() ?? ''

  return { projectId, uid: label.slice(1, -1), identifier }
}

async function addMenuItemAfter(event: Event): Promise<void> {
  const target = event.target
  const trigger = target instanceof Element ? target.closest(TRIGGER) : null

  if (trigger === null || !isFeatureOn('auth/user/edit-user')) {
    return
  }

  const request = editUserTargetOf(trigger)

  if (request === null) {
    return
  }

  const content = await waitForConsoleMenu(trigger)

  if (content === null) {
    return
  }

  prependConsoleMenuItem(content, ITEM_NAME, getMessages().authEditUser.menuItem, (click) => {
    if (!isUserGesture(click)) {
      return
    }

    // Checks again at the moment of the press: it opens only if the row still points to the same user of the same
    // project (after a page change the row belongs to another user).
    const now = editUserTargetOf(trigger)

    if (now === null || now.uid !== request.uid || now.projectId !== request.projectId) {
      return
    }

    // INFO: active project (2026-12-13, plan/projectPlan.ts). When a free user presses this in another project, the
    // pricing dialog opens instead of this dialog.
    if (!allowInProject('auth_edit_user')) {
      return
    }

    openEditUserDialog(request, trigger instanceof HTMLElement ? trigger : null).catch((e) => console.log(e))
  })
}
