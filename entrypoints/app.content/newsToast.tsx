import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { toastNews } from '../../utils/news'
import { currentNewsState } from '../../utils/newsStore'
import { NewsToast, afterToast, noteNewsToasted } from './ui/DoneToast'

// News after an export (2026-12-13, utils/news.ts). An export has no completion toast: the file being downloaded is the
// sign that it finished. So a line of news appears as a toast **only when there is unseen news** (`NewsToast` in
// ui/DoneToast.tsx, on the same surface and in the same place as the completion toast). Without any, nothing appears
// and the export is as before. Each item appears once (`toasted`).
//
// The host works the same way as the cloud save toast (cloudBackupToast.tsx): one closed shadow root at the end of
// `<body>`, taken down when the toast goes away. It is not kept in the host of the Export button because there are five
// screens (Firestore, Authentication, rules, query insights, indexes): this way a single `showExportNewsToast()` line
// is enough for the export of any screen.

export const NEWS_TOAST_HOST_NAME = 'firexport-news-toast'

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let cancelTimer: (() => void) | null = null

/** The content script's context, handed over by the entry point (index.ts) from `main`. */
export function setNewsToastContext(ctx: ContentScriptContext): void {
  context = ctx
}

/**
 * An export finished: if there is an unseen item that has never appeared in a toast, shows its line. Otherwise it does
 * nothing. **It does not throw**: it is called at the end of an export, and news must not make the export fail.
 */
export function showExportNewsToast(): void {
  showNewsToast().catch((e) => console.log(e))
}

async function showNewsToast(): Promise<void> {
  const ctx = context
  const item = toastNews(currentNewsState())

  if (ctx === null || ctx.isInvalid || item === null) {
    return
  }

  if (!host?.shadowHost?.isConnected) {
    host?.remove()
    host = await createShadowRootUi(ctx, {
      name: NEWS_TOAST_HOST_NAME,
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

  host.mounted?.root.render(<NewsToast item={item} />)
  noteNewsToasted(item)

  cancelTimer?.()
  cancelTimer = afterToast(() => {
    cancelTimer = null
    host?.remove()
    host = null
  })
}
