import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { ProjectUpgradeHost } from '../../ui/ProjectGate'
import { DocRenameDialog } from './DocRenameDialog'
import { closeDocRenameDialog, dropDocRenameDialog, getDocRenameDialogState, showDocRenameRequest } from './dialogStore'
import type { RenameRequest } from './dialogStore'

// The host of the dialog that changes a document ID (2026-10-23; since 2026-11-09 also a collection ID): **one**, at
// the end of `<body>`. It is created on the first opening and stays after closing. It follows the same rules as the
// edit dialog's host (edit/dialogHost.tsx): the row that opened the menu disappears when the console redraws the list,
// so the host is not placed inside it.
//
// **It is a closed shadow root**: this dialog reads and writes with the user's IAM permissions (Security Rules do not
// apply). It is closed to keep page scripts from secretly changing the new ID in our field (changing and connecting are
// also checked with `isUserGesture`, DocRenameDialog.tsx).
//
// While the dialog is open it checks every 500ms: if the extension was updated and the context became invalid, or the
// page detached the host, it unmounts everything down to the React root.

export const DOC_RENAME_HOST_NAME = 'firexport-firestore-doc-rename'

const WATCH_INTERVAL_MS = 500

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let creating: Promise<ShadowRootContentScriptUi<{ root: Root }>> | null = null
let watchTimer: ReturnType<typeof setInterval> | null = null

/** The content script's context, passed by the code that hooks up the menu items (menu.ts, collectionMenu.ts). */
export function setDocRenameContext(ctx: ContentScriptContext): void {
  context = ctx
}

/**
 * Opens the dialog. False when it is already open or the context is missing or invalid. `opener` is the element that
 * gets focus back after closing.
 */
export async function openDocRenameDialog(request: RenameRequest, opener: HTMLElement | null = null): Promise<boolean> {
  const ctx = context

  if (ctx === null || ctx.isInvalid || getDocRenameDialogState().request !== null) {
    return false
  }

  await ensureHost(ctx)

  if (ctx.isInvalid || !showDocRenameRequest(request, opener)) {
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
      name: DOC_RENAME_HOST_NAME,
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
          <ProjectUpgradeHost close={closeDocRenameDialog}>
            <DocRenameDialog />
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
    if (getDocRenameDialogState().request === null) {
      stopWatching()
      return
    }

    if (ctx.isInvalid || host?.shadowHost?.isConnected === false) {
      stopWatching()
      removeHost()
      dropDocRenameDialog()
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
