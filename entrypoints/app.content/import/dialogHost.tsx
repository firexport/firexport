import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { ProjectUpgradeHost } from '../ui/ProjectGate'
import { ImportDialog } from './ImportDialog'
import { closeImportDialog, dropImportDialog, getImportDialogState, showImportRequest } from './dialogStore'
import type { ImportDialogRequest } from './dialogStore'

// The host of the import dialog (2026-10-12): **one**, at the end of `<body>`, with a closed shadow root. It is created
// on the first opening and stays after closing (it is used again on the next opening).
//
// **Why it is not inside the icon's host.** The query editor's builder put the dialog in the shadow root of the button
// that opens it, so when the console redraws that place the dialog disappears too. That was fine for the builder, but
// an import **must not disappear while it is writing**: the 'Add document' row of Panel view can be redrawn each time a
// document is clicked, and then either React is not unmounted and only the send loop is left (writing without a
// screen), or it is unmounted and the run is cut off. So the host sits separately at the end of `<body>`, which the
// console does not redraw, and it survives SPA navigation.
//
// **It is a closed shadow root** (2026-10-12). Scripts of the page cannot look inside through `host.shadowRoot`. The
// existing hosts (Export and others) stay open: that is a contract the Tier 1 baseline measured as
// `shadowRootMode: "open"`.
//
// While the dialog is open it checks every 500ms: if the extension was updated and the context became invalid
// (`ctx.isInvalid`), or the page detached the host, it unmounts everything down to the React root. If it was writing,
// RunSection stops sending on unmount (so that no writing without a screen is left).

export const IMPORT_DIALOG_HOST_NAME = 'firexport-import-dialog'

const WATCH_INTERVAL_MS = 500

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let creating: Promise<ShadowRootContentScriptUi<{ root: Root }>> | null = null
let watchTimer: ReturnType<typeof setInterval> | null = null

/** The content script's context, passed by the entry point (index.ts) from `main`. Used to create the dialog host. */
export function setImportDialogContext(ctx: ContentScriptContext): void {
  context = ctx
}

/**
 * Opens the dialog. Call it **only where the user clicked** (after the icon has checked `isUserGesture`). false if it
 * is already open or the context is missing or invalid. `opener` is the element (the icon) that gets the focus back
 * after closing. The destination in the request is a value the caller froze at that moment (dialogStore.ts).
 */
export async function openImportDialog(
  request: ImportDialogRequest,
  opener: HTMLElement | null = null,
): Promise<boolean> {
  const ctx = context

  if (ctx === null || ctx.isInvalid || getImportDialogState().request !== null) {
    return false
  }

  await ensureHost(ctx)

  // INFO: Creating the host is an await too: if another request was opened in the meantime or the context became
  // invalid, do not open.
  if (ctx.isInvalid || !showImportRequest(request, opener)) {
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
      name: IMPORT_DIALOG_HOST_NAME,
      mode: 'closed',
      // INFO: 'inline' gives the host no style. The dialog goes to the top layer through `showModal()`, so where the
      // host sits does not matter; `:host(firexport-import-dialog)` in style.scss sets its height to 0 (so that no
      // extra line appears at the end of `<body>`).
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
          <ProjectUpgradeHost close={closeImportDialog}>
            <ImportDialog />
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
    if (getImportDialogState().request === null) {
      stopWatching()
      return
    }

    if (ctx.isInvalid || host?.shadowHost?.isConnected === false) {
      stopWatching()
      removeHost()
      dropImportDialog()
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
