import { createShadowRootUi } from '#imports'
import type { ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import type { CheckAndRender } from '../type'
import { FeatureHost } from '../ui/Feature'
import { FirestoreQueryInsightsApp } from './App'
import { findQueryInsightsExportAnchor } from './page'

/**
 * The host name. It differs from the read meter tab attached on the same page and from the hosts of the other gates. If
 * they were the same, each one's "is it already attached" would see the other and skip.
 */
export const FIRESTORE_QUERY_INSIGHTS_APP_NAME = 'firexport-firestore-query-insights-app'

/** The same loop interval as the rules, indexes and Authentication gates. */
const WATCH_INTERVAL_MS = 500

let insightsShadow: ShadowRootContentScriptUi<any> | undefined
let isWatchingInsights = false

/**
 * The Export of Firestore > Query insights (2026-11-09): the fourteenth gate. It is attached as the **last child** of
 * the row at the top of the screen (`fire-canvas-bar .fire-canvas-bar-container`; `findQueryInsightsExportAnchor` of
 * page.ts), at the right of the period selector ("Last 24 hours ▾"). It is here because the cards have no action row
 * (the header comment of page.ts). The host has `margin-left: 8px` (`:host(firexport-firestore-query-insights-app)` of
 * style.scss, the same value as the Export of Indexes), and the shared `.wrapper` inside it sets its own 12px to 0.
 *
 * It has the same form as the indexes gate: while the URL is the query insights screen, it checks the place every 500ms
 * and attaches our host if it is not there. "Is it already attached" is asked on the anchor with `:scope >`, and an old
 * host detached by the console is taken down including its React root. Nothing waits for the watching. Changing the
 * period leaves the top row as it is (measured), so the host survives.
 *
 * **The URL is the gate.** The read meter tab is attached on this page too (at the end of the tab row, with a different
 * anchor). When the user leaves this screen, it is removed and the watching stops.
 */
export const checkAndRenderFirestoreQueryInsightsApp: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!isFirestoreQueryInsightsPage(newUrl)) {
    removeInsightsShadow()
    return
  }

  if (isWatchingInsights) {
    return
  }

  isWatchingInsights = true

  watchInsights(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingInsights = false
    })
}

async function watchInsights(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: Removed however it ends (even on a throw).
  try {
    while (!ctx.isInvalid && isFirestoreQueryInsightsPage(new URL(location.href))) {
      await ensureInsightsApp(ctx)

      await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS))
    }
  } finally {
    removeInsightsShadow()
  }
}

async function ensureInsightsApp(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: A host that was detached because the console discarded the row (moving to another database, a redraw) is
  // first taken down including its React root, even if there is no new place yet. A running export ends there with it.
  if (insightsShadow?.shadowHost?.isConnected === false) {
    removeInsightsShadow()
  }

  const anchor = findQueryInsightsExportAnchor()

  if (anchor === null || hasInsightsHost(anchor)) {
    return
  }

  removeInsightsShadow()
  await mountInsightsApp(ctx, anchor)
}

async function mountInsightsApp(ctx: Parameters<CheckAndRender>[2], anchor: Element): Promise<void> {
  const shadow = await createShadowRootUi(ctx, {
    name: FIRESTORE_QUERY_INSIGHTS_APP_NAME,
    // INFO: 'inline' gives the host no style: the top row (flex) just gets one more item. Placing it inside the row and
    // spacing it is done by `:host(firexport-firestore-query-insights-app)` of style.scss.
    position: 'inline',
    anchor,
    append: 'last',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(
        <FeatureHost features={['firestore/rules-indexes/export']}>
          <FirestoreQueryInsightsApp />
        </FeatureHost>,
      )

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. If in the meantime the user left the screen, the console discarded that
  // row, or another run attached first, do not attach (the same second check as in the indexes gate).
  if (!isFirestoreQueryInsightsPage(new URL(location.href)) || !anchor.isConnected || hasInsightsHost(anchor)) {
    shadow.remove()
    return
  }

  shadow.mount()

  insightsShadow = shadow
}

function hasInsightsHost(anchor: Element): boolean {
  return anchor.querySelector(`:scope > ${FIRESTORE_QUERY_INSIGHTS_APP_NAME}`) !== null
}

function removeInsightsShadow(): void {
  insightsShadow?.remove()
  insightsShadow = undefined
}

/**
 * @internal Exported for tests only. Not used outside this module at runtime.
 *
 * Whether this is the **Query insights** screen of Firestore: `/project/{p}/firestore/databases/{db}/query-insights`
 * (measured 2026-11-09). The multi-account prefix (`/u/1/…`) and `?hl=` are accepted too. The other tabs of the same
 * database and the database list are not. These URL segments also belong to Google (the header comment of page.ts).
 */
export function isFirestoreQueryInsightsPage(url: URL): boolean {
  if (url.host !== 'console.firebase.google.com') {
    return false
  }

  const segments = url.pathname.split('/')
  const project = segments.indexOf('project')

  return (
    project !== -1 &&
    Boolean(segments[project + 1]) &&
    segments[project + 2] === 'firestore' &&
    segments[project + 3] === 'databases' &&
    Boolean(segments[project + 4]) &&
    segments[project + 5] === 'query-insights'
  )
}
