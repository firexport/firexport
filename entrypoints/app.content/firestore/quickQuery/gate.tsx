import { createShadowRootUi } from '#imports'
import type { ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import type { CheckAndRender } from '../../type'
import { FeatureHost } from '../../ui/Feature'
import { isPipelineEditorOnScreen, readDataTabGate } from '../checkAndRender'
import { QuickQueryButton } from './QuickQueryButton'
import { setQuickQueryContext } from './dialogHost'

/**
 * The box with the Run and Clear buttons of the query builder (measured 2026-09-24:
 * `f7e-query-builder > mat-card > form > .action-bar > .query-form-actions`). It is where the old recent queries button
 * was; ours sits at its **end**. This box stays in place even when the SPA moves to another query (measured the same
 * day).
 */
const BUILDER_ANCHOR = 'f7e-query-builder .query-form-actions'

const QUICK_QUERY_NAME = 'firexport-firestore-quick-query'

/** How often to watch the place. The same as in the editor gate. */
const WATCH_INTERVAL_MS = 500

let mounted: { ui: ShadowRootContentScriptUi<{ root: Root }>; anchor: Element } | null = null
let isWatching = false

/**
 * The quick query button of the query builder (2026-10-23, quickQuery/QuickQueryButton.tsx). It is next to Run and
 * Clear in the box and takes the place of the old `Recent queries`. **The button of the Enterprise editor is not from
 * this gate**: the host of the editor builder draws it together with its own button (`mountEditorBuilder` in
 * checkAndRender.tsx). At first both were attached here, but in the editor the two hosts were attached in a different
 * order each time and the buttons swapped places (noticed the same day).
 *
 * It has the same shape as the editor gate: while on the Data tab it looks at the place every 500ms and attaches our
 * host if it is not there. The query builder box is drawn anew when coming back by way of the Panel view. The watching
 * is not awaited (the `Promise.all` of the entry point, for the same reason as in the editor app gate).
 */
export const checkAndRenderFirestoreQuickQuery: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  setQuickQueryContext(ctx)

  if (!readDataTabGate(newUrl).isDataTab) {
    removeQuickQuery()
    return
  }

  if (isWatching) {
    return
  }

  isWatching = true

  watch(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatching = false
    })
}

async function watch(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  while (!ctx.isInvalid && readDataTabGate(new URL(location.href)).isDataTab) {
    await ensureQuickQuery(ctx)

    await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS))
  }

  removeQuickQuery()
}

/**
 * The button row of the query builder box. Null when not in the query builder: even if the URL says query builder, it
 * is not when the screen is the editor (switching from a Standard query builder to an Enterprise database leaves the
 * URL unchanged; `isQueryBuilderNow` in checkAndRender.tsx).
 */
function findAnchor(): Element | null {
  if (!readDataTabGate(new URL(location.href)).isQueryView || isPipelineEditorOnScreen()) {
    return null
  }

  return document.querySelector(BUILDER_ANCHOR)
}

async function ensureQuickQuery(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: For a host the console has already removed (it drew the box anew), this takes down the React root too.
  if (mounted !== null && mounted.ui.shadowHost?.isConnected === false) {
    removeQuickQuery()
  }

  const anchor = findAnchor()

  if (anchor === null) {
    removeQuickQuery()
    return
  }

  const host = anchor.querySelector(`:scope > ${QUICK_QUERY_NAME}`)

  if (host !== null && mounted?.anchor === anchor) {
    return
  }

  removeQuickQuery()
  // If a host we do not know is still there (replaced while attaching), it is removed. Left in place, it would keep us
  // from attaching again and the loop would spin for nothing.
  host?.remove()
  await mountQuickQuery(ctx, anchor)
}

async function mountQuickQuery(ctx: Parameters<CheckAndRender>[2], anchor: Element): Promise<void> {
  const ui = await createShadowRootUi(ctx, {
    name: QUICK_QUERY_NAME,
    position: 'inline',
    anchor,
    append: 'last',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(
        <FeatureHost features={['firestore/query/quick-query']}>
          <QuickQueryButton surface="builder" />
        </FeatureHost>,
      )

      return { root }
    },
    onRemove(current?: { root: Root }) {
      current?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. If the user has left the query builder or the console has discarded that
  // place in the meantime, nothing is attached.
  if (findAnchor() !== anchor || anchor.querySelector(`:scope > ${QUICK_QUERY_NAME}`) !== null) {
    ui.remove()
    return
  }

  ui.mount()
  mounted = { ui, anchor }
}

function removeQuickQuery(): void {
  mounted?.ui.remove()
  mounted = null
}
