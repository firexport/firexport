import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { requestGetLicense } from '../../../../utils'
import { canCreateQuickQuery, readQuickQueries } from '../../../../utils/quickQuery'
import type { QuickQuery } from '../../../../utils/quickQuery'
import { QuickQueryDialogRoot } from './QuickQueryDialog'
import {
  QUICK_QUERY_HOST_NAME,
  dropQuickQueryDialog,
  getQuickQueryDialogState,
  showQuickQueryRequest,
  showQuickQueryUpgrade,
} from './dialogStore'
import type { CurrentFilter } from './currentFilter'
import type { QuickSurface } from './support'
import type { QuickQueryPlace } from './useQuickQueries'
import { hasAllFeatures } from '../../plan/projectPlan'

// The host of the quick query form and its pricing dialog (2026-10-23): **one**, at the end of `<body>`. It is made on
// the first opening and stays after closing. The rule is the same as for the host of changing a document ID
// (rename/dialogHost.tsx): the row that opens it is inside the console's filter card, so it disappears when the card
// closes. The host is not put inside the card.
//
// **It is an open shadow root**: this form neither reads nor writes Firestore (only `storage.local` of this device). A
// closed root and the check for input by a real person are measures for the dialogs that write with the user's
// permission.

export { QUICK_QUERY_HOST_NAME }

const WATCH_INTERVAL_MS = 500

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let creating: Promise<ShadowRootContentScriptUi<{ root: Root }>> | null = null
let watchTimer: ReturnType<typeof setInterval> | null = null

/**
 * The context of the content script, passed in by whatever attaches quick queries (the panel's filter card, the query
 * builder gate).
 */
export function setQuickQueryContext(ctx: ContentScriptContext): void {
  context = ctx
}

/**
 * `+`: opens the form if one more can be made, or the pricing dialog if the free number is used up
 * (`canCreateQuickQuery` in utils/quickQuery.ts). The background decides about the license (null if the pass has
 * ended). If it cannot be asked, this counts as no license; within the free number a quick query can still be made.
 * `surfaces` is the 'Works in' line of the form (`QuickQueryDialogRequest` in dialogStore.ts). When the form or the
 * pricing dialog closes, focus goes to `opener`.
 */
export async function startCreateQuickQuery(
  place: QuickQueryPlace,
  fieldHints: string[],
  opener: HTMLElement | null,
  surfaces?: QuickSurface[],
  draft?: CurrentFilter,
): Promise<void> {
  const [license, all] = await Promise.all([requestGetLicense().catch(() => null), readQuickQueries()])

  if (!(await ensureHost())) {
    return
  }

  // INFO: Free also has no limit on the number in the active project (2026-12-13, plan/projectPlan.ts). In a locked
  // project, the place where `+` was pressed blocks it first (QuickQueryBar, QuickQueryButton).
  if (!canCreateQuickQuery(all.length, license !== null || hasAllFeatures())) {
    showQuickQueryUpgrade(opener)
    return
  }

  if (showQuickQueryRequest({ mode: 'create', place, fieldHints, surfaces, draft }, opener)) {
    watchHost()
  }
}

/**
 * The pencil of a pill or row: the form that edits that quick query. The free number is not checked (what the user made
 * stays theirs even if the plan changes). `fallback` gets the focus when the pencil is gone because the query was
 * deleted (the `+` of that row).
 */
export async function startEditQuickQuery(
  query: QuickQuery,
  fieldHints: string[],
  opener: HTMLElement | null,
  fallback: HTMLElement | null = null,
  surfaces?: QuickSurface[],
): Promise<void> {
  if (!(await ensureHost())) {
    return
  }

  if (showQuickQueryRequest({ mode: 'edit', query, fieldHints, surfaces }, opener, fallback)) {
    watchHost()
  }
}

async function ensureHost(): Promise<boolean> {
  const ctx = context

  if (ctx === null || ctx.isInvalid) {
    return false
  }

  if (host?.shadowHost?.isConnected) {
    return true
  }

  removeHost()

  if (creating === null) {
    creating = createShadowRootUi(ctx, {
      name: QUICK_QUERY_HOST_NAME,
      // INFO: The form goes to the top layer with `showModal()` and the pricing dialog with the Popover API, so the
      // position of the host does not matter. style.scss gives it size 0.
      position: 'inline',
      anchor: 'body',
      append: 'last',
      // Keeps the keys of the form and the pricing dialog from going up to `<body>`, where the console's cdk overlay
      // gets them. An Escape that did not pass through the console's form removes the panel filter card open behind and
      // kills the filter icon until a refresh (measured 2026-10-27, `closeFilterCard` in panelFilter.ts; one going up
      // from a dialog was not measured). The document capture listener of the box still sees them.
      isolateEvents: ['keydown'],
      onMount(shadowBody: HTMLElement) {
        const container = document.createElement('div')
        container.id = 'root'
        shadowBody.append(container)

        const root = createRoot(container)

        root.render(<QuickQueryDialogRoot />)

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

  return !ctx.isInvalid
}

function watchHost(): void {
  const ctx = context

  if (watchTimer !== null || ctx === null) {
    return
  }

  watchTimer = setInterval(() => {
    if (getQuickQueryDialogState().request === null) {
      stopWatching()
      return
    }

    if (ctx.isInvalid || host?.shadowHost?.isConnected === false) {
      stopWatching()
      removeHost()
      dropQuickQueryDialog()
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
