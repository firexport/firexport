import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { ReactElement } from 'react'

import { toastNews } from '../../utils/news'
import { currentNewsState } from '../../utils/newsStore'
import { DONE_TOAST_MS, NewsToast, afterToast, noteNewsToasted } from './ui/DoneToast'

// News after an export (2026-12-13, utils/news.ts). An export has no completion toast: the file being downloaded is the
// sign that it finished. So a line of news appears as a toast **only when there is unseen news** (`NewsToast` in
// ui/DoneToast.tsx, on the same surface and in the same place as the completion toast). Without any, nothing appears
// and the export is as before. Each item appears once (`toasted`).
//
// The host works the same way as the cloud save toast (cloudBackupToast.tsx): one closed shadow root at the end of
// `<body>`, taken down when the toast goes away. It is not kept in the host of the Export button because there are five
// screens (Firestore, Authentication, rules, query insights, indexes): this way a single `showExportNewsToast()` line
// is enough for the export of any screen. The toast after an unexpected failure (reportFailure.tsx) uses the same host,
// so only one of the two is ever on screen.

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
  const item = toastNews(currentNewsState())

  if (item !== null && (await renderToast(<NewsToast item={item} />, DONE_TOAST_MS))) {
    noteNewsToasted(item)
  }
}

/** Shows one toast in this host, in place of the one that is there. It does not throw. */
export function showBodyToast(toast: ReactElement, ms: number): void {
  renderToast(toast, ms).catch((e) => console.log(e))
}

/** Whether it was shown: not when the content script's context is missing or invalid. */
async function renderToast(toast: ReactElement, ms: number): Promise<boolean> {
  const ctx = context

  if (ctx === null || ctx.isInvalid) {
    return false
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

  host.mounted?.root.render(toast)

  cancelTimer?.()
  cancelTimer = afterToast(() => {
    cancelTimer = null
    host?.remove()
    host = null
  }, ms)

  return true
}
