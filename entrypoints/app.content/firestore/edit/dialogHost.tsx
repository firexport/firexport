import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { DocEditDialog } from './DocEditDialog'
import { dropDocEditDialog, getDocEditDialogState, showDocEditRequest } from './dialogStore'
import type { DocEditRequest } from './dialogStore'

// The host of the dialog that edits a whole document at once (2026-10-14): **one**, at the end of `<body>`. It is
// created on the first opening and stays after closing. It is not inside the icon's host, for the same reason as the
// import dialog's host (import/dialogHost.tsx): the console redraws the whole document panel (when the document
// changes), and our host inside it disappears with it. If the dialog disappeared while we are clicking through the
// console, there would be no place to say how far the writing got.
//
// **It is a closed shadow root** (since 2026-10-20, the same as the import's). At first (2026-10-14) it was open: it
// only clicked the console's own edit UI, so there was nothing beyond what the page can already do. Now, if the
// console's account is connected as a Google account, this dialog writes with the user's IAM permissions (commit.ts;
// Security Rules do not apply). The console's account is read from a meta tag that the page can change, so the root is
// closed to keep the page from secretly changing the values in our fields (saving and connecting are also checked with
// `isUserGesture`, DocEditDialog.tsx).
//
// While the dialog is open it checks every 500ms: if the extension was updated and the context became invalid, or the
// page detached the host, it unmounts everything down to the React root.

export const DOC_EDIT_HOST_NAME = 'firexport-firestore-doc-edit'

const WATCH_INTERVAL_MS = 500

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let creating: Promise<ShadowRootContentScriptUi<{ root: Root }>> | null = null
let watchTimer: ReturnType<typeof setInterval> | null = null

/** The content script's context, passed by the gate of the Panel view document controls (checkAndRender.tsx). */
export function setDocEditContext(ctx: ContentScriptContext): void {
  context = ctx
}

/**
 * Opens the dialog. false if it is already open or the context is missing or invalid. `opener` is the element (the
 * icon) that gets the focus back after closing.
 */
export async function openDocEditDialog(request: DocEditRequest, opener: HTMLElement | null = null): Promise<boolean> {
  const ctx = context

  if (ctx === null || ctx.isInvalid || getDocEditDialogState().request !== null) {
    return false
  }

  await ensureHost(ctx)

  if (ctx.isInvalid || !showDocEditRequest(request, opener)) {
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
      name: DOC_EDIT_HOST_NAME,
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

        root.render(<DocEditDialog />)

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
    if (getDocEditDialogState().request === null) {
      stopWatching()
      return
    }

    if (ctx.isInvalid || host?.shadowHost?.isConnected === false) {
      stopWatching()
      removeHost()
      dropDocEditDialog()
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
