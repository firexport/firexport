import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { ProjectUpgradeHost } from '../../ui/ProjectGate'
import { closeEditUserDialog, dropEditUserDialog, getEditUserDialogState, showEditUserRequest } from './dialogStore'
import type { EditUserRequest } from './dialogStore'
import { EditUserDialog } from './EditUserDialog'

// The host of the "Edit user" dialog (2026-10-26; from 2026-10-24 to 10-26 it was the host of the claims dialog,
// `firexport-auth-claims`): **one**, at the end of `<body>`. It is created on the first open and stays after closing
// (the notice shown after saving lives here too). It follows the same rule as the host of the dialog that changes a
// document ID (firestore/rename/dialogHost.tsx): the console menu that holds the item closes when it is pressed, and
// the row goes away when the page changes, so the host is not placed inside them.
//
// **It is a closed shadow root**: with the user's IAM permissions (the `identitytoolkit` scope), this dialog changes
// users of the project and **takes a new password**. It is closed so that page scripts cannot read the text in our
// fields or change it unnoticed (saving and connecting are also checked with `isUserGesture`, see EditUserDialog.tsx).
// The key events typed into the fields still bubble up to the document (composed), the same as with the advanced "Add
// user" dialog.
//
// While the dialog is open, it checks every 500ms: if the extension was updated and the context is no longer valid, or
// the page detached the host, the React root is taken down too.

export const AUTH_EDIT_USER_HOST_NAME = 'firexport-auth-edit-user'

const WATCH_INTERVAL_MS = 500

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let creating: Promise<ShadowRootContentScriptUi<{ root: Root }>> | null = null
let watchTimer: ReturnType<typeof setInterval> | null = null

/** The context of the content script, passed by the entry point of the row menu (`startEditUserMenu` in menu.ts). */
export function setEditUserContext(ctx: ContentScriptContext): void {
  context = ctx
}

/**
 * Opens the dialog. False when it is already open or the context is missing or invalid. `opener` is the element that
 * gets focus back after closing.
 */
export async function openEditUserDialog(
  request: EditUserRequest,
  opener: HTMLElement | null = null,
): Promise<boolean> {
  const ctx = context

  if (ctx === null || ctx.isInvalid || getEditUserDialogState().request !== null) {
    return false
  }

  await ensureHost(ctx)

  if (ctx.isInvalid || !showEditUserRequest(request, opener)) {
    return false
  }

  watchHost(ctx)

  return true
}

async function ensureHost(ctx: ContentScriptContext): Promise<void> {
  if (host?.shadowHost?.isConnected) {
    return
  }

  removeHost()

  if (creating === null) {
    creating = createShadowRootUi(ctx, {
      name: AUTH_EDIT_USER_HOST_NAME,
      mode: 'closed',
      // INFO: The dialog goes to the top layer with `showModal()`, so the position of the host does not matter:
      // style.scss sets its height to 0.
      position: 'inline',
      anchor: 'body',
      append: 'last',
      onMount(shadowBody: HTMLElement) {
        const container = document.createElement('div')
        container.id = 'root'
        shadowBody.append(container)

        const root = createRoot(container)

        // INFO: The pricing dialog that [Activate all projects] opens, after closing this dialog, in a project that is
        // not the active project (2026-11-18, ui/ProjectGate.tsx).
        root.render(
          <ProjectUpgradeHost close={closeEditUserDialog}>
            <EditUserDialog />
          </ProjectUpgradeHost>,
        )

        return { root }
      },
      onRemove(mounted?: { root: Root }) {
        mounted?.root.unmount()
      },
    })
      .then((ui) => {
        ui.mount()
        host = ui
        return ui
      })
      .finally(() => {
        creating = null
      })
  }

  await creating
}

function watchHost(ctx: ContentScriptContext): void {
  if (watchTimer !== null) {
    return
  }

  watchTimer = setInterval(() => {
    if (getEditUserDialogState().request === null) {
      stopWatching()
      return
    }

    if (ctx.isInvalid || host?.shadowHost?.isConnected === false) {
      stopWatching()
      removeHost()
      dropEditUserDialog()
    }
  }, WATCH_INTERVAL_MS)
}

function stopWatching(): void {
  if (watchTimer !== null) {
    clearInterval(watchTimer)
    watchTimer = null
  }
}

function removeHost(): void {
  host?.remove()
  host = null
}
