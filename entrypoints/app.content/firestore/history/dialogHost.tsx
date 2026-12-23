import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { DocHistoryDialogRoot } from './DocHistoryDialog'
import {
  dropDocHistoryDialog,
  getDocHistoryDialogState,
  showDocHistoryRequest,
  subscribeDocHistoryDialog,
} from './dialogStore'
import type { DocHistoryRequest } from './dialogStore'

// The host of the document history dialog (2026-10-23): **one**, at the end of `<body>`. It is created on the first
// opening and stays after closing. It follows the same rules as the host for changing a document ID
// (rename/dialogHost.tsx): the document header the icon sits in disappears when the console changes the screen, so the
// host is not placed inside it. This host also shows the pricing dialog (the root in DocHistoryDialog.tsx).
//
// **It is a closed shadow root**: this dialog reads and writes with the user's IAM permissions (Security Rules do not
// apply). Reading, restoring and connecting are also checked with `isUserGesture` (DocHistoryDialog.tsx).
//
// While the dialog is open it checks every 500ms: if the extension was updated and the context became invalid, or the
// page detached the host, it unmounts everything down to the React root.

export const DOC_HISTORY_HOST_NAME = 'firexport-firestore-doc-history'

const WATCH_INTERVAL_MS = 500

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let creating: Promise<ShadowRootContentScriptUi<{ root: Root }>> | null = null
let watchTimer: ReturnType<typeof setInterval> | null = null

/**
 * The content script's context, passed by the gate that attaches the icon to the document header (checkAndRender.tsx).
 */
export function setDocHistoryContext(ctx: ContentScriptContext): void {
  context = ctx
}

/**
 * Opens the dialog. False when it is already open or the context is missing or invalid. `opener` is the element that
 * gets focus back after closing.
 */
export async function openDocHistoryDialog(
  request: DocHistoryRequest,
  opener: HTMLElement | null = null,
): Promise<boolean> {
  const ctx = context

  if (ctx === null || ctx.isInvalid || getDocHistoryDialogState().request !== null) {
    return false
  }

  await ensureHost(ctx)

  if (ctx.isInvalid || !showDocHistoryRequest(request, opener)) {
    return false
  }

  watchHost(ctx)

  return true
}

// INFO: Starts watching when a request is set: not only when the icon opened the dialog, but also when the dialog
// reopened itself with the same request after an activation in the pricing dialog (the root in DocHistoryDialog.tsx;
// the two are linked through the store so that that module does not import this one).
subscribeDocHistoryDialog(() => {
  if (getDocHistoryDialogState().request !== null && context !== null) {
    watchHost(context)
  }
})

async function ensureHost(ctx: ContentScriptContext): Promise<void> {
  if (host?.shadowHost?.isConnected) {
    return
  }

  removeHost()

  if (creating === null) {
    creating = createShadowRootUi(ctx, {
      name: DOC_HISTORY_HOST_NAME,
      mode: 'closed',
      // INFO: The dialog goes to the top layer through `showModal()` and the pricing dialog through the Popover API, so
      // where the host sits does not matter; style.scss sets its height to 0.
      position: 'inline',
      anchor: 'body',
      append: 'last',
      onMount(shadowBody: HTMLElement) {
        const container = document.createElement('div')
        container.id = 'root'
        shadowBody.append(container)

        const root = createRoot(container)

        root.render(<DocHistoryDialogRoot />)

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
    if (getDocHistoryDialogState().request === null) {
      stopWatching()
      return
    }

    if (ctx.isInvalid || host?.shadowHost?.isConnected === false) {
      stopWatching()
      removeHost()
      dropDocHistoryDialog()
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
