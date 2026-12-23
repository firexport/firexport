import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { DoneToast, afterToast } from './ui/DoneToast'

// The toast of cloud save (2026-11-03, cloudBackupVisit.ts). It briefly shows one sentence when quick queries were
// restored from the backup or the probe of a new install turned the backup on.
// It uses the same inverse surface and the same place (bottom center of the screen) as the import's completion notice
// (ui/DoneToast.tsx). The host is one closed shadow root at the end of `<body>`, removed when the notice goes away.
// Clicks pass through it (`pointer-events: none`, `.copied-toast`).

export const CLOUD_BACKUP_TOAST_HOST_NAME = 'firexport-cloud-backup-toast'

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let cancelTimer: (() => void) | null = null

/** The content script's context, handed over by the entry point (index.ts) from `main`. */
export function setCloudBackupToastContext(ctx: ContentScriptContext): void {
  context = ctx
}

/**
 * Shows one sentence for `DONE_TOAST_MS`. If a toast is already up, it replaces the text and restarts the timer. Does
 * nothing if there is no context or it is invalidated.
 */
export async function showCloudBackupToast(text: string): Promise<void> {
  const ctx = context

  if (ctx === null || ctx.isInvalid) {
    return
  }

  if (!host?.shadowHost?.isConnected) {
    host?.remove()
    host = await createShadowRootUi(ctx, {
      name: CLOUD_BACKUP_TOAST_HOST_NAME,
      mode: 'closed',
      position: 'inline',
      anchor: 'body',
      append: 'last',
      onMount(shadowBody: HTMLElement) {
        const container = document.createElement('div')
        shadowBody.append(container)
        const root = createRoot(container)
        return { root }
      },
      onRemove(mounted) {
        mounted?.root.unmount()
      },
    })
    host.mount()
  }

  host.mounted?.root.render(<DoneToast text={text} />)

  cancelTimer?.()

  // Waits while the mouse is over `View` in the news row (`afterToast` in ui/DoneToast.tsx).
  cancelTimer = afterToast(() => {
    cancelTimer = null
    host?.remove()
    host = null
  })
}
