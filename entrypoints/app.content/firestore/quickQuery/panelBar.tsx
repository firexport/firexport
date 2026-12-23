import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { consoleHref } from '../../consoleLocation'
import { FeatureHost } from '../../ui/Feature'
import { isPipelineEditorOnScreen, readDataTabGate } from '../checkAndRender'
import { findCollectionPanels } from '../panelDoc'
import { QuickQueryBar } from './QuickQueryBar'
import { setQuickQueryContext } from './dialogHost'
import { FILTER_CARD, FILTER_CARD_BODY, FILTER_TRIGGER } from './panelFilter'
import { quickQueryDatabaseOf } from './useQuickQueries'

// Attaches the quick query row to the filter card of the Panel view (2026-10-23). The card is made anew in the cdk
// overlay each time the filter icon is pressed and disappears from the DOM when closed (measured; the console's
// component keeps the fields that were not applied). So this is not a URL gate: one listener for clicks on the icon is
// registered once, the same way as for the menu item of changing a document ID (rename/menu.ts). When the card appears,
// our host goes to the very front of its body (`mat-card`), and when the card closes and the host is detached, the
// React root is taken down.
//
// - **Only in the Panel view** (the query builder and editor do not have this icon). It does not depend on the plan or
//   build, and no Google account is needed.
// - These are selectors that Tier 1 does not cover. If Google changes them, the row silently does not appear (the card
//   can still be used).

const BAR_NAME = 'firexport-firestore-quick-query-bar'

/**
 * How long to wait for the console to show the card after the icon is pressed. When measured, it appeared right away.
 */
const CARD_WAIT_MS = 1_000
const CARD_POLL_MS = 20

/** How often to check whether the attached row is still in the card. */
const WATCH_INTERVAL_MS = 500

let bar: ShadowRootContentScriptUi<{ root: Root }> | null = null
let watchTimer: ReturnType<typeof setInterval> | null = null

/** The content script calls this once (index.ts). */
export function startQuickQueryPanel(ctx: ContentScriptContext): void {
  setQuickQueryContext(ctx)

  // INFO: capture: we see the event first even if the console's trigger stops it in its own listener. We do not block
  // it, we only look.
  ctx.addEventListener(
    document,
    'click',
    (event) => {
      mountAfterClick(event, ctx).catch((e) => console.log(e))
    },
    { capture: true },
  )
}

async function mountAfterClick(event: Event, ctx: ContentScriptContext): Promise<void> {
  const target = event.target
  const trigger = target instanceof Element ? target.closest(FILTER_TRIGGER) : null

  if (!(target instanceof Element) || trigger === null || !isPanelViewNow()) {
    return
  }

  // A press of our own (the natural language field reopens the card to insert its answer or to say that it could not;
  // `openFilterCard` in panelFilter.ts) does not count as opened by the user.
  const isOpenedByUs = !event.isTrusted

  const database = quickQueryDatabaseOf(new URL(consoleHref()))
  const body = database === null ? null : await waitForCardBody()

  if (database === null || body === null || ctx.isInvalid || body.querySelector(`:scope > ${BAR_NAME}`) !== null) {
    return
  }

  const card = body.closest(FILTER_CARD)

  if (card === null) {
    return
  }

  // The card is in the cdk overlay and does not know which collection it belongs to, so this is the name of the
  // collection panel that holds the pressed icon. Quick queries are per collection (utils/quickQuery.ts), so if the
  // name cannot be read the row is not drawn: we would not know where to save. The card can still be used.
  const collection = findCollectionPanels().find((panel) => panel.actions.contains(target))?.label

  if (!collection) {
    return
  }

  const place = { ...database, collection }

  removeBar()

  const ui = await createShadowRootUi(ctx, {
    name: BAR_NAME,
    position: 'inline',
    anchor: body,
    append: 'first',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(
        <FeatureHost features={['firestore/collection/quick-query', 'firestore/collection/query-in-words']}>
          <QuickQueryBar card={card} place={place} trigger={trigger} isOpenedByUs={isOpenedByUs} />
        </FeatureHost>,
      )

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. If the card has closed in the meantime, nothing is attached.
  if (!body.isConnected || body.querySelector(`:scope > ${BAR_NAME}`) !== null) {
    ui.remove()
    return
  }

  ui.mount()
  bar = ui
  watchBar()
}

/** The body of the card. Null if it was closed by pressing the icon again. */
async function waitForCardBody(): Promise<Element | null> {
  const deadline = Date.now() + CARD_WAIT_MS

  for (;;) {
    const body = document.querySelector(FILTER_CARD_BODY)

    if (body !== null) {
      return body
    }

    if (Date.now() >= deadline) {
      return null
    }

    await new Promise((resolve) => setTimeout(resolve, CARD_POLL_MS))
  }
}

function watchBar(): void {
  if (watchTimer !== null) {
    return
  }

  watchTimer = setInterval(() => {
    if (bar === null || bar.shadowHost?.isConnected === false) {
      removeBar()
    }
  }, WATCH_INTERVAL_MS)
}

function removeBar(): void {
  bar?.remove()
  bar = null

  if (watchTimer !== null) {
    clearInterval(watchTimer)
    watchTimer = null
  }
}

/**
 * Whether this is the Panel view, that is, neither the query builder nor the editor (the MongoDB-compatible editor has
 * the same URL as the Panel view, so the DOM is checked).
 */
function isPanelViewNow(): boolean {
  const { isDataTab, isQueryView, isEditorView } = readDataTabGate(new URL(consoleHref()))

  return isDataTab && !isQueryView && !isEditorView && !isPipelineEditorOnScreen()
}
