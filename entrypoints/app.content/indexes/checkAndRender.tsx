import { createShadowRootUi } from '#imports'
import type { ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import type { CheckAndRender } from '../type'
import { FeatureHost } from '../ui/Feature'
import { FirestoreIndexesApp } from './App'
import { findIndexesExportAnchor } from './page'

/**
 * The host name. It differs from the read meter tab attached on the same page (`firexport-firestore-read-meter-tab`)
 * and from the hosts of the other gates. If they were the same, each one's "is it already attached" would see the other
 * and skip.
 */
export const FIRESTORE_INDEXES_APP_NAME = 'firexport-firestore-indexes-app'

/** The same loop interval as the rules, meter and Authentication gates. */
const WATCH_INTERVAL_MS = 500

let indexesShadow: ShadowRootContentScriptUi<any> | undefined
let isWatchingIndexes = false

/**
 * The Export of Firestore > Indexes (2026-09-30): the eleventh gate. It is attached as the **last child** of the action
 * row of **the card of the table on screen** (`findIndexesExportAnchor` of page.ts): for manual,
 * `[……][Add index][Export]` of the composite indexes card; for automatic, `[Add exemption][Export]` inside
 * `.table-actions` of the exemptions card (the same kind of place as next to "Add user" in Authentication). The host
 * has `margin-left: 8px` (`:host(firexport-firestore-indexes-app)` of style.scss, the gap those console buttons keep
 * between them), and that 8px is the only gap (the shared `.wrapper` inside that host sets its own 12px to 0; otherwise
 * it would be 20px).
 *
 * **The first version was attached to the row with the manual/automatic toggle.** An Enterprise database (Native or
 * MongoDB compatible) has neither that toggle nor that row, so Export did not appear at all (confirmed in the real
 * console the same day). So it was moved to the action row of the card, which every database has.
 *
 * **The host lives inside the card.** When manual ↔ automatic is switched, the console discards the card and the host
 * is detached with it. The loop takes the detached host down, including its React root, and attaches a new one to the
 * other card (there is always one host). The card of the empty state has no action row, so there is no Export either:
 * that table has nothing to export (the advanced `firestore.indexes.json` cannot be exported from that screen either;
 * if the other screen has indexes, it is exported there).
 *
 * It has the same form as the rules and Authentication gates: while the URL is the indexes page, it checks the place
 * every 500ms and attaches our host if it is not there. "Is it already attached" is asked on the anchor with
 * `:scope >`, and an old host detached by the console is taken down including its React root. Nothing waits for the
 * watching.
 *
 * **The URL is the gate.** The read meter tab is attached on this page too (the eighth gate, at the end of the tab row,
 * with a different anchor). The Export of the rules page (the tenth) is on a different page. When the user leaves the
 * indexes page, it is removed and the watching stops.
 */
export const checkAndRenderFirestoreIndexesApp: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!isFirestoreIndexesPage(newUrl)) {
    removeIndexesShadow()
    return
  }

  if (isWatchingIndexes) {
    return
  }

  isWatchingIndexes = true

  watchIndexes(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingIndexes = false
    })
}

async function watchIndexes(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: Removed however it ends (even on a throw).
  try {
    while (!ctx.isInvalid && isFirestoreIndexesPage(new URL(location.href))) {
      await ensureIndexesApp(ctx)

      await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS))
    }
  } finally {
    removeIndexesShadow()
  }
}

async function ensureIndexesApp(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: A host that was detached because the console discarded the card (manual ↔ automatic, a redraw) is first taken
  // down including its React root, even if there is no new place yet. A running export and the notice after an export
  // (App.tsx) end there with it.
  if (indexesShadow?.shadowHost?.isConnected === false) {
    removeIndexesShadow()
  }

  const anchor = findIndexesExportAnchor()

  if (anchor === null || hasIndexesHost(anchor)) {
    return
  }

  // The place exists but our host is not in it. If the old one is still attached somewhere else (another card, an old
  // row), remove it and attach a new one. There is one host.
  removeIndexesShadow()
  await mountIndexesApp(ctx, anchor)
}

async function mountIndexesApp(ctx: Parameters<CheckAndRender>[2], anchor: Element): Promise<void> {
  const shadow = await createShadowRootUi(ctx, {
    name: FIRESTORE_INDEXES_APP_NAME,
    // INFO: 'inline' gives the host no style: the action row (flex) just gets one more item. Placing the host inside
    // the row and spacing it from the console's buttons is done by `:host(firexport-firestore-indexes-app)` of
    // style.scss (`:host{all:initial}` makes display inline).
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
          <FirestoreIndexesApp />
        </FeatureHost>,
      )

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. If in the meantime the user left the indexes page, the console discarded
  // that row, or another run attached first, do not attach (the same second check as in the rules, meter tab and
  // Authentication gates).
  if (!isFirestoreIndexesPage(new URL(location.href)) || !anchor.isConnected || hasIndexesHost(anchor)) {
    shadow.remove()
    return
  }

  shadow.mount()

  indexesShadow = shadow
}

function hasIndexesHost(anchor: Element): boolean {
  return anchor.querySelector(`:scope > ${FIRESTORE_INDEXES_APP_NAME}`) !== null
}

function removeIndexesShadow(): void {
  indexesShadow?.remove()
  indexesShadow = undefined
}

/**
 * @internal Exported for tests only. Not used outside this module at runtime.
 *
 * Whether this is the **Indexes** page of Firestore: `/project/{p}/firestore/databases/{db}/indexes` (manual) and what
 * is below it (`/indexes/automatic`, automatic, measured 2026-09-30). The multi-account prefix (`/u/1/…`) and `?hl=`
 * and `?selectedTab=` are accepted too. The other tabs of the same database (Data, Rules, …) and the database list are
 * not. These URL segments also belong to Google (the header comment of page.ts).
 */
export function isFirestoreIndexesPage(url: URL): boolean {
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
    segments[project + 5] === 'indexes'
  )
}
