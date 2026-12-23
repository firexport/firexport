import { createShadowRootUi } from '#imports'
import type { ShadowRootContentScriptUi } from '#imports'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { isFeatureOn, subscribeFeatureSwitches } from '../../../utils/featureSwitchStore'
import { reportConsoleMiss } from '../consoleMiss'
import { hasGoogleApiPermission } from '../../../utils/googleApi'
import { readReadMeterTabHidden, watchReadMeterTabHidden } from '../../../utils/readMeter'
import type { CheckAndRender } from '../type'
import { FirestoreApp } from './App'
import { EditorBuilderButton } from './EditorBuilder'
import { ExplainViewSelect } from './ExplainViewSelect'
import { ConsoleExplainBox, ConsoleExplainHead } from './explainGemini/ConsoleExplainGemini'
import type { ConsoleExplain } from './explainGemini/ConsoleExplainGemini'
import type { ExplainScreen } from './ExplainViewSelect'
import { PanelImport } from './import/PanelImport'
import { setDocEditContext } from './edit/dialogHost'
import { currentProjectPlan, isProjectBlocked, subscribeProjectPlan } from '../plan/projectPlan'
import { Feature, FeatureHost } from '../ui/Feature'
import { currentExplainView, startExplainView, subscribeExplainView } from './explainView'
import { PanelDocEdit } from './edit/PanelDocEdit'
import { PanelDocHistory } from './history/PanelDocHistory'
import { setDocHistoryContext } from './history/dialogHost'
import { PanelDocCopy, trackPanelDocView } from './PanelDocCopy'
import { PanelGoTo } from './PanelGoTo'
import { PanelListFields } from './listFields/PanelListFields'
import { PipelineExplainCard } from './PipelineExplainCard'
import { QueryExplainCard } from './QueryExplainCard'
import { QuickQueryButton } from './quickQuery/QuickQueryButton'
import { ReadMeterTab } from './ReadMeterTab'
import { EDITOR_LEFT_ACTIONS_SELECTOR } from './consoleEditor'
import {
  HEADER_ACTIONS,
  findCollectionPanels,
  findDocumentPanels,
  findPanelShowing,
  readPanelDocumentPaths,
} from './panelDoc'
import { readPanelCollectionPaths } from './panelList'
import { latestPipelineRun, pipelineRunStamp } from './pipeline'
import { isPipelineExplainOnScreen, pipelineExplainOf } from './pipelineExplain'
import type { PipelineExplain } from './pipelineExplain'
import { collectionIdOfQueryUrl, isExplainOnScreen, readLatestQueryExplain } from './queryExplain'
import type { QueryExplain } from './queryExplain'
import { dataRouteIndex, readDatabasePrefix } from './util'

let prevShadow: ShadowRootContentScriptUi<any> | undefined
let isRenderingFirestoreApp = false

export const checkAndRenderFirestoreApp: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  const { isDataTab, isQueryView } = readDataTabGate(newUrl)

  const isQueryBuilder = isDataTab && isQueryView

  if (!isQueryBuilder) {
    if (prevShadow) {
      prevShadow.remove()
    }

    return
  }

  if (isRenderingFirestoreApp) {
    return
  }

  const alreadyShadow = document.querySelector('firexport-firestore-app')

  if (alreadyShadow) {
    return
  }

  isRenderingFirestoreApp = true

  try {
    await waitForAnchor('h2.title', 'h2.title', { point: 'anchor_timeout:query_title', stillHere: isQueryBuilderNow })

    // INFO: waitForAnchor waits up to 60 seconds without looking at the URL. An SPA navigation may have left for Panel
    // view in the meantime, and the removal branch of the run that navigated away cannot stop this in-flight mount,
    // because prevShadow does not exist yet (it is assigned only after the mount is finished). Mounting anyway would
    // show the export UI in Panel view, which has no table to scrape. So after every await, the current location is
    // checked again.
    if (!isQueryBuilderNow()) {
      return
    }

    const shadow = await createShadowRootUi(ctx, {
      name: 'firexport-firestore-app',
      position: 'inline',
      anchor: 'h2.title',
      append: 'after',
      // INFO: createShadowRootUi always passes the body element of the shadow root as the first argument of onMount.
      onMount(shadowBody: HTMLElement) {
        const container = document.createElement('div')
        container.id = 'root'
        shadowBody.append(container)

        const root = createRoot(container)

        root.render(
          <FeatureHost features={['firestore/query/export']}>
            <FirestoreApp />
          </FeatureHost>,
        )

        return { root }
      },
      onRemove(mounted?: { root: Root }) {
        mounted?.root.unmount()
      },
    })

    // INFO: createShadowRootUi is an await too. There is no await between this check and the mount, so the window is
    // closed.
    if (!isQueryBuilderNow()) {
      shadow.remove()
      return
    }

    shadow.mount()

    prevShadow = shadow
  } catch (e) {
    console.log(e)
  } finally {
    isRenderingFirestoreApp = false
  }
}

/**
 * The body of the 'Query explain' tab (measured 2026-10-22, Chrome 155, Korean, dark):
 * `… f7e-data-table > mat-card > mat-tab-group > mat-tab-body > .mat-mdc-tab-body-content > f7e-data-table-explain-tab-content > fire-code-block`.
 * **The query builder (`f7e-query-view`) and the Enterprise query editor (`f7e-single-panel-data-explorer`, both Native
 * and MongoDB-compatible) use the same component** (all three measured the same day). What differs is the content of
 * the code block: `explainMetrics` JSON in the query builder, `explainStats` text in the editor (pipelineExplain.ts).
 * So the anchor of each screen is narrowed to its ancestor to tell them apart.
 *
 * Inside the code block (measured 2026-10-23): `fire-code-block` (border, `overflow: hidden`) > `div.code-wrapper` >
 * `fire-expandable` (`position: relative`) > `div.fire-expandable` > `div.expandable-content-container`. It holds only
 * two things: the box with the raw text (`div.fire-code-block.c5e-code-block`, padding `20px 40px 20px 20px`) and the
 * copy button (a 40px circle, `position: absolute; top: 0; right: 0`). The view mode button is attached at the end of
 * that box and sits right to the left of the copy button (style.scss). The summary card is attached at the **very
 * front** of the box and sits above the raw text, so the content changes within one block (like a Mermaid block in
 * Notion).
 */
const EXPLAIN_SURFACES = [
  {
    surface: 'query',
    scope: 'f7e-query-view f7e-data-table',
    anchor: 'f7e-query-view f7e-data-table-explain-tab-content',
  },
  {
    surface: 'pipeline',
    scope: 'f7e-single-panel-data-explorer f7e-data-table',
    anchor: 'f7e-single-panel-data-explorer f7e-data-table-explain-tab-content',
  },
] as const
const QUERY_EXPLAIN_CODE = 'fire-code-block'
/**
 * The box inside the code block that holds the raw text box and the copy button. The card and the view mode button
 * attach here.
 */
const QUERY_EXPLAIN_CONTAINER = 'fire-code-block .expandable-content-container'
/** The raw text box inside that box. Hidden in the visual view. */
const QUERY_EXPLAIN_RAW = ':scope > .fire-code-block'
const QUERY_EXPLAIN_NAME = 'firexport-firestore-query-explain'
const QUERY_EXPLAIN_VIEW_NAME = 'firexport-firestore-query-explain-view'
/**
 * The box with Gemini's simple explanation of a query explain (2026-12-19): at the very front inside the code block,
 * even before the card.
 */
const QUERY_EXPLAIN_GEMINI_NAME = 'firexport-firestore-explain-gemini'

/**
 * What should be on the screen now. The `explain` object is the identity of the run: when it changes, the UI is removed
 * and attached anew.
 */
type ShownExplain =
  | { surface: 'query'; explain: QueryExplain; collectionId: string | null }
  | { surface: 'pipeline'; explain: PipelineExplain; isMongo: boolean; database: string; arrivedAt: number }

/**
 * Created once, then attached and detached, because creating one has an await that loads the CSS (see the comment on
 * the gate below). There are three: the card, the view mode button (with ✦ before it) and the simple explanation box.
 */
let queryExplainUi: ShadowRootContentScriptUi<{ root: Root }> | undefined
let queryExplainViewUi: ShadowRootContentScriptUi<{ root: Root }> | undefined
let queryExplainGeminiUi: ShadowRootContentScriptUi<{ root: Root }> | undefined
let queryExplainUiCreating: Promise<void> | null = null
/** The run drawn by the card that is attached (or being attached now). */
let queryExplainShown: ShownExplain | null = null
/**
 * The run followed by the view mode button that is attached (or being attached now). The simple explanation box has the
 * same run (they attach and detach together).
 */
let queryExplainViewShown: ShownExplain | null = null
/** The console's raw text box that the visual view has hidden, kept to restore it. */
let queryExplainHiddenRaw: HTMLElement | null = null
let queryExplainObserver: MutationObserver | null = null
let queryExplainObserved: Element | null = null
/** Whether the view mode is being listened to. This is set up only once in the life of this content script. */
let isFollowingExplainView = false
let isWatchingQueryExplain = false

/**
 * The summary card and the view mode button of the 'Query explain' tab (2026-10-22 and 23,
 * docs/query-explain-visualization.md): the thirteenth gate. It attaches to the query builder (QueryExplainCard.tsx)
 * and the Enterprise query editor (PipelineExplainCard.tsx).
 *
 * **View modes** (since 2026-10-23, utils/queryExplainView.ts): a button (ExplainViewSelect.tsx) sits to the left of
 * the copy button of the console's code block, and the view chosen on that device decides what is drawn: raw (the
 * default: no card, the console as is), split (the card above the raw text), or visual (only the card: the raw text box
 * is hidden, and the copy button stays and copies the raw text). A change in another tab is followed (explainView.ts).
 * A run that cannot be summarized (one that failed the identity check below) has neither button nor card, just the
 * console as is.
 *
 * **It does not attach once per URL change as the Export app does.** The result card keeps only the body of the
 * selected tab in the DOM (measured: the 'Query explain' body is an empty shell while not selected). So every click on
 * the tab creates a new anchor, and the URL does not change then (measured).
 *
 * **It attaches in the very frame in which the console draws the tab body** (2026-10-22, so that the layout does not
 * shift). The first version looked every 500ms and went through `createShadowRootUi` (an await that fetches the CSS)
 * and an async render each time it attached. So the console's JSON was drawn first, and about 150ms later the card
 * squeezed in above it and pushed the JSON down by 294px (measured). Now:
 *
 * - The shadow UIs are created **once, in advance** (on entering the Data tab, long before the tab is clicked).
 *   Attaching only calls `mount()`, which is synchronous. The view mode is read at that time too.
 * - A `MutationObserver` on the result card decides and attaches the moment the tab body appears. The callback is a
 *   microtask of the very task in which the console changed the DOM, so it runs **before** painting. Measured: in the
 *   first callback, 5 to 6ms after the click on the tab, the code block and its text (up to `executionDuration`) were
 *   already there, and when 278px were inserted in that callback, the code block was below it from the first frame (no
 *   frame in between). The height animation of the tab group (`mat-mdc-tab-group-dynamic-height`) did not write a
 *   height directly, so it did not jump at the end either. Hiding the raw text in the visual view happens in the same
 *   callback, so the raw text does not flash for a frame.
 * - `onMount` draws with `flushSync`, so React's render is not postponed to the next task.
 *
 * The 500ms loop remains. It creates the UIs, moves the observer when the result card is drawn anew, and picks up
 * missed changes (from before the observer was set). There is a single decision, `syncQueryExplain`: when the anchor
 * exists and its code block shows the last run that this tab has received, it attaches (`isExplainOnScreen` in
 * queryExplain.ts for the query builder, `isPipelineExplainOnScreen` in pipelineExplain.ts for the editor: the last run
 * of that database). Otherwise it detaches and restores the raw text, so that wrong numbers never sit above the explain
 * of a COUNT run (`:runAggregationQuery`, which we do not receive) or of another run.
 *
 * **Ask Gemini** (2026-12-19, explainGemini/ConsoleExplainGemini.tsx): the shadow UI of the view mode button also draws
 * the ✦ before it, and the simple explanation box is a third shadow UI, attached at the very front inside the code
 * block (before the card). Both follow the same run as the view mode button and attach and detach with it. The box
 * draws nothing when nothing was asked.
 *
 * It watches on the whole Data tab: the editor in MongoDB-compatible mode has no view in the URL, and when switching
 * from the Standard query builder to an Enterprise database the screen is the editor while the URL still says
 * `view=query-view` (see the comment on the editor app gate). The anchor tells the screens apart. The watching is not
 * awaited (`Promise.all` in the entry point). On leaving the Data tab it detaches, disconnects the observer and stops.
 */
export const checkAndRenderFirestoreQueryExplain: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!readDataTabGate(newUrl).isDataTab) {
    stopQueryExplain()
    return
  }

  if (isWatchingQueryExplain) {
    return
  }

  isWatchingQueryExplain = true

  watchQueryExplain(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingQueryExplain = false
    })
}

async function watchQueryExplain(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // The view mode is read before the tab is clicked (to attach in the right shape in that very frame). When it changes,
  // through the button in this tab or in another tab, the decision is made again.
  await startExplainView()
  if (!isFollowingExplainView) {
    isFollowingExplainView = true

    const resync = () => {
      try {
        syncQueryExplain()
      } catch (e) {
        console.log(e)
      }
    }

    subscribeExplainView(resync)
    // INFO: When the active project is chosen or changes ([Activate this project] in the pricing dialog, the popup, a
    // license), the card is attached or detached right away (2026-12-13).
    subscribeProjectPlan(resync)
    subscribeFeatureSwitches(resync)
  }

  while (!ctx.isInvalid && isDataTabUrlNow()) {
    await ensureQueryExplainUi(ctx)
    observeQueryExplainScope()
    syncQueryExplain()

    await new Promise((resolve) => setTimeout(resolve, PIPELINE_WATCH_INTERVAL_MS))
  }

  stopQueryExplain()
}

async function ensureQueryExplainUi(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  if (queryExplainUi && queryExplainViewUi && queryExplainGeminiUi) {
    return
  }

  queryExplainUiCreating ??= Promise.all([
    createShadowRootUi(ctx, {
      name: QUERY_EXPLAIN_NAME,
      position: 'inline',
      // Finds the current body each time it attaches, because every selection of the tab creates a new body. It is the
      // box of the screen chosen by the attaching side (syncQueryExplain).
      anchor: () => findExplainContainer()?.container ?? null,
      // The very front of the box inside the code block, so the card sits above the raw text (in the visual view the
      // raw text is hidden). The simple explanation box goes before it (syncQueryExplain puts it back in front).
      append: 'first',
      onMount(shadowBody: HTMLElement) {
        const container = document.createElement('div')
        container.id = 'root'
        shadowBody.append(container)

        const root = createRoot(container)
        const shown = queryExplainShown

        // INFO: Drawn synchronously, to be painted in the same frame. The attaching side (syncQueryExplain) always
        // calls mount after deciding what to draw.
        if (shown !== null) {
          flushSync(() => {
            root.render(
              shown.surface === 'query' ? (
                <QueryExplainCard explain={shown.explain} collectionId={shown.collectionId} />
              ) : (
                <PipelineExplainCard explain={shown.explain} />
              ),
            )
          })
        }

        return { root }
      },
      onRemove(mounted?: { root: Root }) {
        mounted?.root.unmount()
      },
    }),
    createShadowRootUi(ctx, {
      name: QUERY_EXPLAIN_VIEW_NAME,
      position: 'inline',
      anchor: () => findExplainContainer()?.container ?? null,
      // The end of the box (after the copy button). style.scss places it to the left of the copy button with an
      // absolute position.
      append: 'last',
      onMount(shadowBody: HTMLElement) {
        const container = document.createElement('div')
        container.id = 'root'
        shadowBody.append(container)

        const root = createRoot(container)
        const shown = queryExplainViewShown

        if (shown !== null) {
          flushSync(() => {
            root.render(
              <ConsoleExplainHead shown={consoleExplainOf(shown)}>
                <Feature id="firestore/query/query-explain">
                  <ExplainViewSelect screen={screenOf(shown)} />
                </Feature>
              </ConsoleExplainHead>,
            )
          })
        }

        return { root }
      },
      onRemove(mounted?: { root: Root }) {
        mounted?.root.unmount()
      },
    }),
    createShadowRootUi(ctx, {
      name: QUERY_EXPLAIN_GEMINI_NAME,
      // Creating and deleting an index (writes with the user's Google permission, explainGemini/IndexRow.tsx) sits in
      // here. The root is closed so that the page cannot find our button.
      mode: 'closed',
      position: 'inline',
      anchor: () => findExplainContainer()?.container ?? null,
      // The very front of the box inside the code block, even before the card (in every view it comes before the
      // content).
      append: 'first',
      onMount(shadowBody: HTMLElement) {
        const container = document.createElement('div')
        container.id = 'root'
        shadowBody.append(container)

        const root = createRoot(container)
        const shown = queryExplainViewShown

        if (shown !== null) {
          flushSync(() => {
            root.render(
              <Feature id="firestore/query/explain-gemini">
                <ConsoleExplainBox shown={consoleExplainOf(shown)} />
              </Feature>,
            )
          })
        }

        return { root }
      },
      onRemove(mounted?: { root: Root }) {
        mounted?.root.unmount()
      },
    }),
  ])
    .then(([card, view, gemini]) => {
      queryExplainUi = card
      queryExplainViewUi = view
      queryExplainGeminiUi = gemini
    })
    .finally(() => {
      queryExplainUiCreating = null
    })

  await queryExplainUiCreating
}

/**
 * Sets the observer on the result card. When the card was drawn anew (the user went to another query or database), it
 * moves to the new card. The query builder and the editor are never on one screen together.
 */
function observeQueryExplainScope(): void {
  const scope =
    EXPLAIN_SURFACES.map((surface) => document.querySelector(surface.scope)).find((found) => found !== null) ?? null

  if (scope === queryExplainObserved) {
    return
  }

  queryExplainObserver?.disconnect()
  queryExplainObserved = scope

  if (scope === null) {
    return
  }

  queryExplainObserver ??= new MutationObserver(() => {
    try {
      syncQueryExplain()
    } catch (e) {
      console.log(e)
    }
  })
  // The text arrives together with the code block when it is drawn (measured), and the only thing watched is the body
  // appearing and disappearing, so childList is enough.
  queryExplainObserver.observe(scope, { childList: true, subtree: true })
}

/**
 * The 'Query explain' body on the current screen, the box inside its code block, and which screen it is. null if there
 * is none.
 */
function findExplainContainer(): { surface: ShownExplain['surface']; anchor: Element; container: Element } | null {
  for (const { surface, anchor } of EXPLAIN_SURFACES) {
    const found = document.querySelector(anchor)
    const container = found?.querySelector(QUERY_EXPLAIN_CONTAINER) ?? null

    if (found && container) {
      return { surface, anchor: found, container }
    }
  }

  return null
}

/**
 * What to draw on that screen now: only when the last run this tab has received is the run of that code block.
 * Otherwise null.
 */
function explainToShow(surface: ShownExplain['surface'], codeText: string): ShownExplain | null {
  const url = new URL(location.href)

  if (surface === 'query') {
    const explain = readLatestQueryExplain()

    return explain !== null && isExplainOnScreen(codeText, explain)
      ? { surface, explain, collectionId: collectionIdOfQueryUrl(url) }
      : null
  }

  const database = readDatabasePrefix(url)
  const run = database === null ? undefined : latestPipelineRun(database)
  const explain = pipelineExplainOf(run)

  return explain !== null && database !== null && isPipelineExplainOnScreen(codeText, explain)
    ? {
        surface,
        explain,
        isMongo: run?.isMongo === true,
        database,
        arrivedAt: pipelineRunStamp(database)?.arrivedAt ?? Date.now(),
      }
    : null
}

/**
 * What should be on the screen now: the view mode button and, depending on the view, the card and the raw text. **It is
 * synchronous** (in the observer callback it has to finish before painting). While the UIs do not exist yet, it does
 * nothing; the loop creates them and calls it again. Changes made by the hosts we attach also arrive here, and when
 * nothing differs, nothing is touched.
 */
function syncQueryExplain(): void {
  const cardUi = queryExplainUi
  const viewUi = queryExplainViewUi
  const geminiUi = queryExplainGeminiUi

  if (cardUi === undefined || viewUi === undefined || geminiUi === undefined) {
    return
  }

  const found = isDataTabUrlNow() ? findExplainContainer() : null
  const codeText = found?.anchor.querySelector(QUERY_EXPLAIN_CODE)?.textContent ?? null
  const next = found === null || codeText === null ? null : explainToShow(found.surface, codeText)

  if (found === null || next === null) {
    unmountQueryExplain()
    return
  }

  // The view mode button (with ✦ before it) and the simple explanation box. They appear in every view, as long as the
  // run can be summarized.
  if (
    !(
      queryExplainViewShown?.explain === next.explain &&
      viewUi.shadowHost.parentElement === found.container &&
      geminiUi.shadowHost.parentElement === found.container
    )
  ) {
    // On a tab change the console removes the whole body. The React root of the detached host is taken down as well,
    // and the UI is attached to the new body.
    if (viewUi.mounted !== undefined) {
      viewUi.remove()
    }

    if (geminiUi.mounted !== undefined) {
      geminiUi.remove()
    }

    queryExplainViewShown = next
    viewUi.mount()
    geminiUi.mount()
  }

  // INFO: In a blocked project (2026-12-13: not the active project of the free plan, plan/projectPlan.ts) the card does
  // not attach by itself, and the raw text shows (the console as is). The button appears, and clicking it opens the
  // pricing dialog (ExplainViewSelect.tsx).
  // A user who turned the feature off gets the raw text too (2026-12-20, utils/featureSwitches.ts). The view mode
  // button is removed inside its own host.
  const view =
    isProjectBlocked(currentProjectPlan()) || !isFeatureOn('firestore/query/query-explain')
      ? 'raw'
      : currentExplainView()

  if (view === 'raw') {
    unmountQueryExplainCard()
    showQueryExplainRaw()
    return
  }

  if (!(queryExplainShown?.explain === next.explain && cardUi.shadowHost.parentElement === found.container)) {
    unmountQueryExplainCard()
    queryExplainShown = next
    cardUi.mount()

    // The card attaches at the very front too, so the simple explanation box is moved before it again (the shadow root
    // and React survive the move).
    if (geminiUi.shadowHost.parentElement === found.container) {
      found.container.prepend(geminiUi.shadowHost)
    }
  }

  // The shape of the card (in the split view, the line that separates it from the raw text) is given through an
  // attribute of the host (`:host([data-view])` in style.scss).
  cardUi.shadowHost.dataset.view = view

  if (view === 'visual') {
    hideQueryExplainRaw(found.container)
  } else {
    showQueryExplainRaw()
  }
}

/**
 * The visual view: hides the console's raw text box. The copy button is outside that box, so it stays. If another box
 * was hidden, that one is restored first.
 */
function hideQueryExplainRaw(container: Element): void {
  const raw = container.querySelector<HTMLElement>(QUERY_EXPLAIN_RAW)

  if (raw === queryExplainHiddenRaw) {
    return
  }

  showQueryExplainRaw()

  if (raw) {
    raw.style.setProperty('display', 'none')
    queryExplainHiddenRaw = raw
  }
}

function showQueryExplainRaw(): void {
  queryExplainHiddenRaw?.style.removeProperty('display')
  queryExplainHiddenRaw = null
}

function unmountQueryExplainCard(): void {
  if (queryExplainUi?.mounted !== undefined) {
    queryExplainUi.remove()
  }

  queryExplainShown = null
}

function unmountQueryExplain(): void {
  unmountQueryExplainCard()

  if (queryExplainViewUi?.mounted !== undefined) {
    queryExplainViewUi.remove()
  }

  if (queryExplainGeminiUi?.mounted !== undefined) {
    queryExplainGeminiUi.remove()
  }

  queryExplainViewShown = null
  showQueryExplainRaw()
}

function stopQueryExplain(): void {
  queryExplainObserver?.disconnect()
  queryExplainObserved = null
  unmountQueryExplain()
}

/** Where Gemini for query explain is: the query builder or the query editor. */
function consoleExplainOf(shown: ShownExplain): ConsoleExplain {
  return shown.surface === 'query'
    ? { surface: 'builder', explain: shown.explain }
    : {
        surface: 'editor',
        explain: shown.explain,
        isMongo: shown.isMongo,
        database: shown.database,
        arrivedAt: shown.arrivedAt,
      }
}

/** The screen value for analytics, the same as in the export event. */
function screenOf(shown: ShownExplain): ExplainScreen {
  if (shown.surface === 'query') {
    return 'firestore'
  }

  return shown.isMongo ? 'firestore_mongo' : 'firestore_editor'
}

/** Whether the current URL is the Data tab (whatever the view is: the anchor tells the screens apart). */
function isDataTabUrlNow(): boolean {
  return readDataTabGate(new URL(location.href)).isDataTab
}

/**
 * The result title of the Enterprise query editor ("Query results"). The Export button attaches right after it, in the
 * same place and shape as after `h2.title` in the query builder (measured 2026-09-24: `h2.title` and the column picker
 * are in the `.fire-canvas-bar-container` (one flex row) of the `fire-canvas-bar` inside
 * `f7e-single-panel-data-explorer`). **The scope is kept narrow**, because it must not be confused with the `h2.title`
 * of the query builder screen.
 *
 * `?view=editor-view` in Native mode and the Data tab in MongoDB-compatible mode are **the same editor**
 * (`f7e-single-panel-data-explorer`). The Standard edition does not have this element (the query builder is
 * `f7e-query-view`, and Panel view is `f7e-multiple-panel-data-viewer`).
 */
const PIPELINE_ANCHOR = 'f7e-single-panel-data-explorer h2.title'
const PIPELINE_APP_NAME = 'firexport-firestore-pipeline-app'

/** How often the editor screen is checked. One check is two or three `querySelector` calls, so it is cheap. */
const PIPELINE_WATCH_INTERVAL_MS = 500

let pipelineShadow: ShadowRootContentScriptUi<any> | undefined
let isWatchingPipeline = false

/**
 * Export of the Enterprise query editor (2026-09-24).
 *
 * **Unlike the other gates, it is not done after attaching once per URL change.** This was measured:
 *
 * 1. **MongoDB-compatible mode cannot be told by the URL.** The editor opens at `…/data` and `…/data/~2Fabc` (without
 *    view). When the database is switched from the Native editor it comes with `?view=editor-view` still attached, and
 *    from Panel view with `?view=panel-view`. That is the same shape as Panel view in Standard. So this looks at the
 *    DOM (the editor element).
 * 2. **When the database changes, the console draws the whole editor anew** (a marked element disappeared). Our host
 *    disappears with it. The URL changes too, but that notification can arrive before the new editor, and asking "is it
 *    attached already?" at that moment sees the old host and skips (the same trap as the Panel view document gate,
 *    which remembers by path).
 *
 * 3. **When switching from the Standard query builder to an Enterprise database, the URL stays
 *    `?view=query-view&scopeName=…`** (measured). The screen is the editor, but the URL says query builder.
 *
 * So while on the Data tab, whatever the view is, it **checks at a short interval**: when the editor title is there and
 * our host is not next to it, it attaches. Moving around inside the editor (clicking a collection in the explorer,
 * running the query again, visiting the 'Query explain' tab) keeps the title (measured: the mark stayed), so nothing is
 * attached again. On leaving the Data tab it is removed and stops.
 *
 * The watching is not awaited. It is in the same `Promise.all` as the other gates, so awaiting it here would mean that
 * the handling of every URL change never finishes for as long as the user is in Panel view.
 */
export const checkAndRenderFirestorePipelineApp: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!isPipelineCandidate(newUrl)) {
    removePipelineShadow()
    return
  }

  if (isWatchingPipeline) {
    return
  }

  isWatchingPipeline = true

  watchPipelineSurface(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingPipeline = false
    })
}

async function watchPipelineSurface(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  while (!ctx.isInvalid && isPipelineCandidate(new URL(location.href))) {
    const anchor = document.querySelector(PIPELINE_ANCHOR)

    if (anchor !== null && !hasPipelineHostAfter(anchor)) {
      // INFO: If the old host is still around (the console already detached it together with the editor), its React
      // root is taken down too before attaching anew.
      removePipelineShadow()
      await mountPipelineApp(ctx, anchor)
    } else if (anchor === null && pipelineShadow?.shadowHost?.isConnected === false) {
      // INFO: The user left the editor (for Panel view or the query builder). The console has already detached the
      // host, so only the React root is taken down.
      removePipelineShadow()
    }

    await new Promise((resolve) => setTimeout(resolve, PIPELINE_WATCH_INTERVAL_MS))
  }

  removePipelineShadow()
}

async function mountPipelineApp(ctx: Parameters<CheckAndRender>[2], anchor: Element): Promise<void> {
  const shadow = await createShadowRootUi(ctx, {
    name: PIPELINE_APP_NAME,
    position: 'inline',
    anchor,
    append: 'after',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(
        <FeatureHost features={['firestore/query/export']}>
          <FirestoreApp surface="pipeline" />
        </FeatureHost>,
      )

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. If the user left the Data tab or the console dropped that title in the
  // meantime, it does not attach.
  if (!isPipelineCandidate(new URL(location.href)) || !anchor.isConnected) {
    shadow.remove()
    return
  }

  shadow.mount()

  pipelineShadow = shadow
}

function removePipelineShadow(): void {
  pipelineShadow?.remove()
  pipelineShadow = undefined
}

/**
 * The host name of the builder. It differs from the app's (`firexport-firestore-pipeline-app`) on purpose: if they were
 * the same, the "is it attached already?" check of one would see the host of the other and skip.
 */
const EDITOR_BUILDER_NAME = 'firexport-firestore-editor-builder'

let editorBuilderShadow: ShadowRootContentScriptUi<any> | undefined
let isWatchingEditorBuilder = false

/**
 * The **builder** of the Enterprise query editor (2026-09-25, firestore/EditorBuilder.tsx): the seventh gate.
 *
 * It has the same shape as the editor app gate (`checkAndRenderFirestorePipelineApp`) for the same reasons: the editor
 * in MongoDB-compatible mode cannot be told by the URL, and the console draws the whole editor anew when the database
 * changes (measured 2026-09-24). So while on the Data tab, it looks at the place every 500ms and attaches when our host
 * is not there.
 *
 * - **There is one place** (the fifth version, 2026-09-26): the button that opens the builder, at the **end** of the
 *   left button box that holds `Save` (`fire-explorer-card-left-actions`). The dialog lives in the shadow root of that
 *   button and goes to the top layer when it opens. Up to the fourth version there were two places (a toggle next to
 *   save, and a form in place of the editor; the form covered CodeMirror).
 * - **"Is it attached already?" is asked of the anchor** (`:scope > host`). Asked of the whole document, it would see
 *   an old host still left next to the newly drawn editor and skip. A host that the console detached is taken down
 *   including its React root, and a dialog that was open disappears with it.
 *
 * The watching is not awaited (`Promise.all` in the entry point, for the same reason as the editor app gate).
 */
export const checkAndRenderFirestoreEditorBuilder: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!isPipelineCandidate(newUrl)) {
    removeEditorBuilderShadow()
    return
  }

  if (isWatchingEditorBuilder) {
    return
  }

  isWatchingEditorBuilder = true

  watchEditorBuilderSurface(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingEditorBuilder = false
    })
}

async function watchEditorBuilderSurface(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  while (!ctx.isInvalid && isPipelineCandidate(new URL(location.href))) {
    await ensureEditorBuilder(ctx)

    await new Promise((resolve) => setTimeout(resolve, PIPELINE_WATCH_INTERVAL_MS))
  }

  removeEditorBuilderShadow()
}

async function ensureEditorBuilder(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: A host that the console has already detached (it drew the editor anew) is taken down including its React
  // root. This comes first, even when the new place does not exist yet: the loop stops and a dialog that was open goes
  // away.
  if (editorBuilderShadow?.shadowHost?.isConnected === false) {
    removeEditorBuilderShadow()
  }

  const anchor = document.querySelector(EDITOR_LEFT_ACTIONS_SELECTOR)

  if (anchor === null || hasEditorBuilderHost(anchor)) {
    return
  }

  // The place is there, but our host is not in it. If an old one remains (attached somewhere else), it is removed and a
  // new one attached. With two buttons, two dialogs would edit the same session.
  removeEditorBuilderShadow()
  await mountEditorBuilder(ctx, anchor)
}

async function mountEditorBuilder(ctx: Parameters<CheckAndRender>[2], anchor: Element): Promise<void> {
  const shadow = await createShadowRootUi(ctx, {
    name: EDITOR_BUILDER_NAME,
    position: 'inline',
    anchor,
    append: 'last',
    onMount(shadowBody: HTMLElement, _shadowRoot: ShadowRoot, shadowHost: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      // INFO: The button is given its own host element. When the console draws the editor anew and the host comes off,
      // the button stops its own loop.
      //
      // The quick query button (2026-10-23, quickQuery/QuickQueryButton.tsx) lives in **the same host**. At first its
      // own gate attached it separately, but the two hosts attached in a different sequence each time and the order
      // flipped (quick queries were drawn first, and the place changed when the query builder was drawn). In one React
      // root they always appear together and always in this order.
      root.render(
        <FeatureHost features={['firestore/query/editor-builder', 'firestore/query/quick-query']}>
          <div className="editor-actions">
            <Feature id="firestore/query/editor-builder">
              <EditorBuilderButton host={shadowHost} />
            </Feature>
            <Feature id="firestore/query/quick-query">
              <QuickQueryButton surface="editor" />
            </Feature>
          </div>
        </FeatureHost>,
      )

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. If the user left the Data tab or the console dropped that place in the
  // meantime, it does not attach (the same second check as in the editor app gate).
  if (!isPipelineCandidate(new URL(location.href)) || !anchor.isConnected || hasEditorBuilderHost(anchor)) {
    shadow.remove()
    return
  }

  shadow.mount()

  editorBuilderShadow = shadow
}

function hasEditorBuilderHost(anchor: Element): boolean {
  return anchor.querySelector(`:scope > ${EDITOR_BUILDER_NAME}`) !== null
}

function removeEditorBuilderShadow(): void {
  editorBuilderShadow?.remove()
  editorBuilderShadow = undefined
}

/**
 * The tab list of the Firestore tab bar (measured 2026-09-26, Chrome 153, Korean, dark):
 * `fire-feature-bar-tabs > div > nav.mat-mdc-tab-nav-bar[role=tablist] > .mat-mdc-tab-link-container > .mat-mdc-tab-list > .mat-mdc-tab-links`
 * (display: flex) holds the console's tabs (`a.mat-mdc-tab-link`, 40px high). One more child at its end sits like a tab
 * right after 'Query insights': the nav grew from 422 to 576px (our tab is 154px), and the pagination (arrows) stayed
 * off.
 *
 * **This bar does not belong to Firestore alone**: the Authentication pages (Users, Sign-in method, …) use the same
 * `fire-feature-bar-tabs` (measured the same day). So the gate is the URL (`isFirestoreDatabasePage`) and not the
 * selector.
 */
const READ_METER_TAB_ANCHOR = 'fire-feature-bar-tabs nav.mat-mdc-tab-nav-bar .mat-mdc-tab-links'
const READ_METER_TAB_NAME = 'firexport-firestore-read-meter-tab'

let readMeterTabShadow: ShadowRootContentScriptUi<any> | undefined
let isWatchingReadMeterTab = false

/**
 * Whether the user has hidden the tab on the read meter page (READ_METER_TAB_HIDDEN_KEY in utils/readMeter.ts,
 * 2026-09-27). **null while unknown**, and nothing is attached during that time, so that the tab does not flash up and
 * disappear in the console of someone who has hidden it. After the first read it is kept current by listening to
 * `storage.onChanged`: when the tab is hidden or restored on the read meter page in another tab, the loop of this tab
 * removes or attaches it on its next turn (500ms). No refresh is needed.
 */
let readMeterTabHidden: boolean | null = null

/** The first read. It reads only once and listens after that. The loop runs only after waiting for it. */
let readMeterTabHiddenKnown: Promise<void> | null = null

function followReadMeterTabHidden(): Promise<void> {
  if (readMeterTabHiddenKnown) {
    return readMeterTabHiddenKnown
  }

  // INFO: Listening is set up first. A value that changes before the first read has finished is the newer one, so a
  // first read that ends late does not overwrite it.
  let hasChanged = false

  watchReadMeterTabHidden((hidden) => {
    hasChanged = true
    readMeterTabHidden = hidden
  })

  // The read never throws (when it cannot be read, the tab is shown; utils/readMeter.ts).
  readMeterTabHiddenKnown = readReadMeterTabHidden().then((hidden) => {
    if (!hasChanged) {
      readMeterTabHidden = hidden
    }
  })

  return readMeterTabHiddenKnown
}

/**
 * The **entry point** of the read meter (2026-09-26, firestore/ReadMeterTab.tsx): the eighth gate. On every subpage of
 * a Firestore database (Data, Rules (Security in Enterprise), Indexes, Disaster recovery, Usage, Query insights) it
 * attaches the `Console usage` tab (`Read meter` until 2026-12-11) at the **end** of the tab bar. It does not depend on
 * the plan: the tab appears for everyone. When a Free user clicks it in a project that is not the active one, the
 * pricing dialog opens instead of the extension page (or the dialog that confirms the active project, when there is
 * none yet; `allowInProject` in ReadMeterTab.tsx).
 *
 * It has the same shape as the editor builder gate: while the URL is a page of a Firestore database, it looks at the
 * place every 500ms and attaches when our host is not there. It is not done after attaching once per URL change,
 * because the bar is drawn **separately** from the URL notification. The notification of the first load
 * (DOMContentLoaded) can arrive before the console draws the bar. When the bar is drawn anew (on leaving Firestore and
 * coming back or on changing the database; this was not measured for this bar, it is the trap the editor and panel
 * gates ran into), asking "is it attached already?" at that moment would see the old host of the old bar and skip. So
 * that question is asked of the anchor with `:scope >`, and an old host that the console detached is taken down
 * including its React root.
 *
 * **The bar stays the same when the tab changes** (measured: after clicking the Rules tab it was the same nav element,
 * and a child inserted there was still alive). So while moving around inside Firestore, what was attached once stays,
 * and one turn of the loop is two `querySelector` calls.
 *
 * The watching is not awaited (`Promise.all` in the entry point, for the same reason as the editor app gate). On
 * leaving Firestore it is removed and stops.
 *
 * **The user can hide it** (decided 2026-09-27, with the button in the header of the read meter page). While hidden it
 * is not attached, and an attached one is removed. This only makes the console screen less cluttered and does not block
 * the way to the meter: the read meter button of the toolbar popup is always there.
 */
export const checkAndRenderFirestoreReadMeterTab: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!isFirestoreDatabasePage(newUrl)) {
    removeReadMeterTabShadow()
    return
  }

  if (isWatchingReadMeterTab) {
    return
  }

  isWatchingReadMeterTab = true

  watchReadMeterTab(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingReadMeterTab = false
    })
}

async function watchReadMeterTab(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  await followReadMeterTabHidden()

  while (!ctx.isInvalid && isFirestoreDatabasePage(new URL(location.href))) {
    await ensureReadMeterTab(ctx)

    await new Promise((resolve) => setTimeout(resolve, PIPELINE_WATCH_INTERVAL_MS))
  }

  removeReadMeterTabShadow()
}

async function ensureReadMeterTab(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: A host that came off because the console drew the bar anew is taken down first, including its React root,
  // even when the new bar does not exist yet.
  if (readMeterTabShadow?.shadowHost?.isConnected === false) {
    removeReadMeterTabShadow()
  }

  // When it is hidden or not known yet, it does not attach. One that was attached when it got hidden (just now, in
  // another window) is removed here.
  if (readMeterTabHidden !== false) {
    removeReadMeterTabShadow()
    return
  }

  const anchor = document.querySelector(READ_METER_TAB_ANCHOR)

  if (anchor === null || hasReadMeterTabHost(anchor)) {
    return
  }

  // The place is there, but our host is not in it. If an old one is still attached somewhere else (the old bar), it is
  // removed and a new one attached. There is only one tab.
  removeReadMeterTabShadow()
  await mountReadMeterTab(ctx, anchor)
}

async function mountReadMeterTab(ctx: Parameters<CheckAndRender>[2], anchor: Element): Promise<void> {
  const shadow = await createShadowRootUi(ctx, {
    name: READ_METER_TAB_NAME,
    // INFO: 'inline' gives the host no style at all; the flex row just gets one more item. What makes the host as high
    // as the row is `:host(firexport-firestore-read-meter-tab)` in style.scss (`:host{all:initial}` makes the display
    // inline).
    position: 'inline',
    anchor,
    append: 'last',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(<ReadMeterTab />)

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. If the user left Firestore or the console dropped that bar in the
  // meantime, it does not attach (the same second check as in the editor builder gate).
  if (
    !isFirestoreDatabasePage(new URL(location.href)) ||
    !anchor.isConnected ||
    hasReadMeterTabHost(anchor) ||
    readMeterTabHidden !== false
  ) {
    shadow.remove()
    return
  }

  shadow.mount()

  readMeterTabShadow = shadow

  // INFO: Makes the Material tab bar measure its pagination (arrows) again. The bar checks for overflow **only when its
  // own tabs (MatTabLink) are added, when the size or text (textContent) of the nav changes, or when the window size
  // changes**. Our host is none of the three (its text is in the shadow and does not count in the nav's textContent).
  // At a width where the nav cannot grow any more (a narrow window, windows side by side, long English labels) our tab
  // would stay cut off without arrows. One window resize event is enough: ViewportRuler picks it up within 150ms and
  // runs realign and updatePagination. It is sent once, on attaching. **That width never came up in measurements**
  // (2026-09-26, Korean console, viewport 500 to 1440px): the nav stayed at 576px including our tab, and when it was
  // narrow the page scrolled horizontally (our tab was always visible inside the nav). It stays as a safety net for
  // languages with longer labels and other layouts.
  window.dispatchEvent(new Event('resize'))
}

function hasReadMeterTabHost(anchor: Element): boolean {
  return anchor.querySelector(`:scope > ${READ_METER_TAB_NAME}`) !== null
}

function removeReadMeterTabShadow(): void {
  readMeterTabShadow?.remove()
  readMeterTabShadow = undefined
}

/**
 * @internal Exported only for tests. At runtime it is not used outside this module.
 *
 * Whether this is a page of **one** Firestore **database**: `/project/{p}/firestore/databases/{db}/…` (any subpage:
 * Data, Rules, Security, Indexes, Disaster recovery, Usage, Query insights). The database list (nothing after
 * `…/firestore/databases`) and other products (such as `…/authentication/…`, which uses the same tab bar) are not. The
 * prefix for multiple accounts (`/u/1/project/…`) is accepted, as in `readDataTabGate`.
 */
export function isFirestoreDatabasePage(url: URL): boolean {
  if (url.host !== 'console.firebase.google.com') {
    return false
  }

  const segments = url.pathname.split('/')
  const project = segments.indexOf('project')

  return (
    project >= 0 &&
    Boolean(segments[project + 1]) &&
    segments[project + 2] === 'firestore' &&
    segments[project + 3] === 'databases' &&
    Boolean(segments[project + 4])
  )
}

/**
 * The URLs where the editor can come up: **the whole Data tab.** The view cannot tell. The editor in MongoDB-compatible
 * mode has no view or one that was carried along, and when the database is switched from the Standard query builder,
 * the editor comes up with `view=query-view` still there (measured).
 */
function isPipelineCandidate(url: URL): boolean {
  return readDataTabGate(url).isDataTab
}

/**
 * Whether our host is right after that title. When the editor is drawn anew, the title is new too, so it does not pair
 * with the old host.
 */
function hasPipelineHostAfter(anchor: Element): boolean {
  return anchor.nextElementSibling?.tagName.toLowerCase() === PIPELINE_APP_NAME
}

/** The icons that live in the one host of the document header. */
const PANEL_DOC_FEATURES = ['firestore/document/copy', 'firestore/document/edit', 'firestore/document/history'] as const

/** One per document. With two documents in the path there are two icons. */
let prevDocShadows: ShadowRootContentScriptUi<any>[] = []

/**
 * The document paths being drawn (or drawn already), joined together. The gate of the Panel view document controls
 * tells by this whether it is the same screen.
 *
 * **This is why "is it mounted already?" is not asked of the DOM.** The app gate attaches and detaches only when the
 * screen changes, but these controls have to attach again **every time the document changes**. When the document
 * changes, the console draws that panel completely anew (measured 2026-09-23), and our host disappears with it. The URL
 * changes first and the panel is dropped later, so asking with `document.querySelector` at that moment would see **the
 * old host that is still alive** and skip because it is "already there", and the new document would never get one. So
 * it is remembered by path, and when the path changes the old one is removed first and then a new one attached.
 */
let renderedDocKey: string | null = null

function removeDocShadows() {
  for (const shadow of prevDocShadows) {
    shadow.remove()
  }

  prevDocShadows = []
}

/**
 * The copy icon (PanelDocCopy) shown before the ⋮ of the header for **every document** selected in Panel view, and
 * after it in the same host the edit icon (edit/PanelDocEdit.tsx, 2026-10-14): copy, edit, ⋮.
 *
 * The query builder gets the app (FirestoreApp), and in Panel view every selected document gets these icons.
 */
export const checkAndRenderFirestorePanelDoc: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  const { isDataTab, isQueryView } = readDataTabGate(newUrl)
  const targets = isDataTab && !isQueryView ? readPanelDocumentPaths(newUrl) : []
  const key = panelKeyOfTargets(newUrl, targets)

  if (key === null) {
    removeDocShadows()
    renderedDocKey = null
    return
  }

  // INFO: Even on the same screen, the icons are attached again when the console has **already detached** them
  // (2026-09-24). The query editor of the Enterprise edition (`?view=editor-view`) removes the whole panel and leaves
  // the path as it is. On coming back, panel → editor → panel, the key was the same and read as "already drawn", so the
  // icon never attached again. It is not told by the view in the URL, because when switching from the editor to a
  // Standard database, **Panel view** opens with `?view=editor-view` still there (measured).
  if (renderedDocKey === key && !areAllDetached(prevDocShadows)) {
    return
  }

  // INFO: The screen changed. The old icons are removed first: before the console drops the old panel, our host is
  // still alive, and leaving it would give two icons together with the one of the new screen.
  removeDocShadows()
  renderedDocKey = key

  // The dialog that the edit icon opens lives in its own host at the end of `<body>`. This is the context that creates
  // that host (edit/dialogHost.tsx). The dialog of the history icon works the same way (history/dialogHost.tsx).
  setDocEditContext(ctx)
  setDocHistoryContext(ctx)

  try {
    // Waits until as many panels are drawn as there are documents. Waiting for only one would end with the icon missing
    // on the later documents of a deep path.
    await waitForAnchor(
      () => (findDocumentPanels().length >= targets.length ? (findDocumentPanels()[0]?.actions ?? null) : null),
      `document panel header ×${targets.length}`,
      // INFO: It counts as a console change only when **not a single** panel was found. When only some panels of a deep
      // path are drawn, the console may just be slow.
      {
        point: 'anchor_timeout:panel_header',
        stillHere: () => isPanelDocNow(key) && findDocumentPanels().length === 0,
      },
    )

    // INFO: The anchor polling takes up to 60 seconds. If the user went to another document or left for the query
    // builder in the meantime, it stops here. The two gates above have the same second check in the same place for the
    // same reason.
    if (!isPanelDocNow(key)) {
      return
    }

    for (const target of targets) {
      // INFO: **Attaches only when the screen shows this document at exactly this path, and to the panel that shows the
      // path.** Attaching the icon while the document on the screen and the document in the URL disagree would copy the
      // wrong document, and that is a silent data error.
      //
      // Until 2026-10-06 only the **label (Document ID)** of "the nth document panel" was compared. But in Panel view,
      // going back changes only the URL and leaves the screen as it is (the console's own behavior). After moving from
      // `users/u1` to `profiles/u1` and going back to `users/u1`, the URL is `users/u1` and the screen `profiles/u1`,
      // but both labels are `u1`, so the icon attached, and clicking it copied **the document of the URL** from the
      // cache.
      if (!findPanelShowing(target.path)?.querySelector(HEADER_ACTIONS)) {
        continue
      }

      const shadow = await createShadowRootUi(ctx, {
        name: 'firexport-firestore-panel-doc',
        // INFO: Inside the ⋮ box that the console keeps on the right of the header (`.right-container`), **before**
        // that button. It is 'inline', so apart from one more item in that flex row it does not touch the layout.
        position: 'inline',
        anchor: () => findPanelShowing(target.path)?.querySelector<HTMLElement>(HEADER_ACTIONS) ?? null,
        append: 'first',
        onMount(shadowBody: HTMLElement) {
          const container = document.createElement('div')
          container.id = 'root'
          shadowBody.append(container)

          const root = createRoot(container)

          // INFO: The edit icon (2026-10-14, edit/PanelDocEdit.tsx) is **in the same host** too, after the copy icon:
          // copy, edit, ⋮. There is no second host because this gate compares, removes and attaches again by host, so
          // the two must always attach and detach together. The history icon (2026-10-23, history/PanelDocHistory.tsx)
          // is in the same host as well, after edit: copy, edit, history, ⋮. It reads with the Google account, so it
          // appears only in builds whose manifest has `identity` (the same switch as for the menu item that changes the
          // Document ID). The plan and the connection do not matter here: the dialog does the blocking.
          root.render(
            <FeatureHost features={PANEL_DOC_FEATURES}>
              <Feature id="firestore/document/copy">
                <PanelDocCopy target={target} />
              </Feature>
              <Feature id="firestore/document/edit">
                <PanelDocEdit target={target} />
              </Feature>
              {hasGoogleApiPermission() ? (
                <Feature id="firestore/document/history">
                  <PanelDocHistory target={target} />
                </Feature>
              ) : null}
            </FeatureHost>,
          )

          return { root }
        },
        onRemove(mounted?: { root: Root }) {
          mounted?.root.unmount()
        },
      })

      if (!isPanelDocNow(key)) {
        shadow.remove()
        return
      }

      prevDocShadows.push(shadow)

      shadow.mount()
    }

    // Once per tab (trackPanelDocView in PanelDocCopy.tsx). When all three are turned off, nothing was seen.
    if (prevDocShadows.length > 0 && PANEL_DOC_FEATURES.some((key) => isFeatureOn(key))) {
      trackPanelDocView()
    }
  } catch (e) {
    console.log(e)

    // INFO: Clears the memory so that the next URL change can try again. Otherwise, coming back to the same screen
    // would read as "already drawn" and it would never attach.
    if (renderedDocKey === key) {
      renderedDocKey = null
    }
  }
}

/**
 * The key that identifies one screen: the database and the paths. Without a path it is null, and the gate removes what
 * is there. Shared by the document controls and the document ID go-to control.
 *
 * **The database is part of it** (2026-10-06). When only the paths were used, going between the same path (`users/u1`)
 * of two databases gave the same key and the old icon stayed. Clicking it before the console removed the old panel
 * copied from the cache of **the other database** (the copy takes the database from the URL at the moment of the
 * click), and after the removal there was no icon until the next URL change.
 */
function panelKeyOfTargets(url: URL, targets: Array<{ path: string }>): string | null {
  return targets.length === 0 ? null : [readDatabasePrefix(url) ?? '', ...targets.map((t) => t.path)].join('\n')
}

/** One per collection. In a deep path the panels of the ancestor collections each get one too. */
let prevGoToShadows: ShadowRootContentScriptUi<any>[] = []
let renderedGoToKey: string | null = null

function removeGoToShadows() {
  for (const shadow of prevGoToShadows) {
    shadow.remove()
  }

  prevGoToShadows = []
}

/**
 * The document ID go-to control shown on every **collection** header of Panel view (PanelGoTo).
 *
 * It is the twin of the document controls gate: it comes up on the same screen, and for the same reason it remembers
 * "is it attached already?" by **path** and not by the DOM (on a move the console draws the whole panel anew, and the
 * URL changes first). They are not merged into one because the place and the number differ: this one attaches to
 * collection headers, once per collection path, and the other to document headers, once per document path.
 */
export const checkAndRenderFirestorePanelGoTo: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  const { isDataTab, isQueryView } = readDataTabGate(newUrl)
  const targets = isDataTab && !isQueryView ? readPanelCollectionPaths(newUrl) : []
  const key = panelKeyOfTargets(newUrl, targets)

  if (key === null) {
    removeGoToShadows()
    renderedGoToKey = null
    return
  }

  // INFO: The same rule as for the document controls: after the console has detached it, it attaches again even with
  // the same key.
  if (renderedGoToKey === key && !areAllDetached(prevGoToShadows)) {
    return
  }

  removeGoToShadows()
  renderedGoToKey = key

  try {
    await waitForAnchor(
      () => (findCollectionPanels().length >= targets.length ? (findCollectionPanels()[0]?.actions ?? null) : null),
      `collection panel header ×${targets.length}`,
      {
        point: 'anchor_timeout:panel_header',
        stillHere: () => isPanelGoToNow(key) && findCollectionPanels().length === 0,
      },
    )

    if (!isPanelGoToNow(key)) {
      return
    }

    for (const target of targets) {
      // INFO: Attaches only when the screen shows this collection at exactly this path, and to that panel: the same
      // rule as for the document controls. Taking the user to the wrong collection is a silent data error. While only
      // the label (collection ID) was compared (until 2026-10-06), going back so that the URL was `pa/fx_group` and the
      // screen `pb/fx_group` attached a go-to control with the path of `pa` to the `fx_group` panel of `pb`. The
      // preview showed the documents of `pa`, and typing an ID switched the whole screen to `pa` (measured).
      if (!findPanelShowing(target.path)?.querySelector(HEADER_ACTIONS)) {
        continue
      }

      const shadow = await createShadowRootUi(ctx, {
        name: 'firexport-firestore-panel-goto',
        // INFO: Inside the box that the console keeps on the right of the header (`.right-container`), in its **first
        // place**. That box already has the console's own document filter button and the ⋮ (measured 2026-09-23).
        position: 'inline',
        anchor: () => findPanelShowing(target.path)?.querySelector<HTMLElement>(HEADER_ACTIONS) ?? null,
        append: 'first',
        onMount(shadowBody: HTMLElement) {
          const container = document.createElement('div')
          container.id = 'root'
          shadowBody.append(container)

          const root = createRoot(container)

          root.render(
            <FeatureHost features={['firestore/collection/go-to']}>
              <PanelGoTo collectionPath={target.path} collectionId={target.collectionId} />
            </FeatureHost>,
          )

          return { root }
        },
        onRemove(mounted?: { root: Root }) {
          mounted?.root.unmount()
        },
      })

      if (!isPanelGoToNow(key)) {
        shadow.remove()
        return
      }

      prevGoToShadows.push(shadow)

      shadow.mount()
    }
  } catch (e) {
    console.log(e)

    if (renderedGoToKey === key) {
      renderedGoToKey = null
    }
  }
}

/** One per collection, like the go-to control. */
let prevListFieldsShadows: ShadowRootContentScriptUi<any>[] = []
let renderedListFieldsKey: string | null = null

function removeListFieldsShadows() {
  for (const shadow of prevListFieldsShadows) {
    shadow.remove()
  }

  prevListFieldsShadows = []
}

/** The name of the go-to control's host. Our icon goes right after it. */
const GOTO_HOST = 'firexport-firestore-panel-goto'

/**
 * In the box on the right of the header, **right after the go-to control**, or at the very front when there is no go-to
 * control (not attached yet). Whichever attaches first, the result is `[go-to][list fields][console filter][⋮]`,
 * because the go-to control always attaches at the very front (`append: 'first'`).
 */
function appendAfterGoTo(anchor: Element, ui: Element) {
  const goTo = Array.from(anchor.children).find((child) => child.localName === GOTO_HOST)

  if (goTo) {
    goTo.after(ui)
  } else {
    anchor.prepend(ui)
  }
}

/**
 * 'Fields in list', shown on every **collection** header of Panel view (2026-12-10, listFields/PanelListFields.tsx).
 *
 * It is the twin of the go-to gate: it attaches to the same headers, once per collection path, remembers "is it
 * attached already?" with the same key (the database and the paths), and attaches to a panel only when the screen shows
 * exactly that path. They are not merged into one, to keep its box separate from the go-to control's host (the check
 * that closes on an outside click works by host). It also attaches in a database where real-time updates are off, but
 * then it does not draw the icon (that is decided by the component, which looks at the console's bottom row).
 */
export const checkAndRenderFirestorePanelListFields: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  const { isDataTab, isQueryView } = readDataTabGate(newUrl)
  const targets = isDataTab && !isQueryView ? readPanelCollectionPaths(newUrl) : []
  const key = panelKeyOfTargets(newUrl, targets)

  if (key === null) {
    removeListFieldsShadows()
    renderedListFieldsKey = null
    return
  }

  if (renderedListFieldsKey === key && !areAllDetached(prevListFieldsShadows)) {
    return
  }

  removeListFieldsShadows()
  renderedListFieldsKey = key

  try {
    await waitForAnchor(
      () => (findCollectionPanels().length >= targets.length ? (findCollectionPanels()[0]?.actions ?? null) : null),
      `collection panel header ×${targets.length}`,
      {
        point: 'anchor_timeout:panel_header',
        stillHere: () => isPanelGoToNow(key) && findCollectionPanels().length === 0,
      },
    )

    // INFO: The same check as for the go-to control: whether it is the same screen (the Data tab, not the query
    // builder, the same collection paths).
    if (!isPanelGoToNow(key)) {
      return
    }

    for (const target of targets) {
      if (!findPanelShowing(target.path)?.querySelector(HEADER_ACTIONS)) {
        continue
      }

      const shadow = await createShadowRootUi(ctx, {
        name: 'firexport-firestore-panel-list-fields',
        position: 'inline',
        anchor: () => findPanelShowing(target.path)?.querySelector<HTMLElement>(HEADER_ACTIONS) ?? null,
        append: appendAfterGoTo,
        onMount(shadowBody: HTMLElement) {
          const container = document.createElement('div')
          container.id = 'root'
          shadowBody.append(container)

          const root = createRoot(container)

          root.render(
            <FeatureHost features={['firestore/collection/list-fields']}>
              <PanelListFields collectionPath={target.path} collectionId={target.collectionId} />
            </FeatureHost>,
          )

          return { root }
        },
        onRemove(mounted?: { root: Root }) {
          mounted?.root.unmount()
        },
      })

      if (!isPanelGoToNow(key)) {
        shadow.remove()
        return
      }

      prevListFieldsShadows.push(shadow)

      shadow.mount()
    }
  } catch (e) {
    console.log(e)

    if (renderedListFieldsKey === key) {
      renderedListFieldsKey = null
    }
  }
}

/**
 * The row where the import icon of a Panel view collection sits: the 'Add document' host directly under that
 * collection's panel (`findPanelShowing`). Measured 2026-10-12 (Chrome 155, Korean, English and German, dark,
 * `firexport-test`): the children of `f7e-panel` are, in order, `f7e-panel-header`, this one, and
 * `div.cdk-virtual-scrollable`, and there is **one, only in collection panels** (in a deep path, one per ancestor
 * collection panel). `button.add-data-button` matches every panel (Start collection, Add field), so it is not used. It
 * is not found by its text ('Add document') either, because that is translated. **Tier 1 does not capture this
 * anchor**: if the test-id changes, the icon silently disappears.
 */
const ADD_DOCUMENT_ROW = ':scope > f7e-panel-add-data-button[data-test-id="add-document-button"]'
const PANEL_IMPORT_NAME = 'firexport-firestore-panel-import'
/**
 * The attribute that is on at our host while the console's 'Add document' row is hovered (`followRowHover`,
 * `:host([data-row-hover])` in style.scss).
 */
const ROW_HOVER_ATTRIBUTE = 'data-row-hover'

/**
 * The attached icons, one per collection path. `anchor` is the row with the hover listeners, and `release` removes
 * those listeners.
 */
const panelImports = new Map<string, { shadow: ShadowRootContentScriptUi<any>; anchor: Element; release: () => void }>()
let isWatchingPanelImport = false

/**
 * The **import icon** of a Panel view collection (2026-10-12, the only entry point of the Firestore import,
 * firestore/import/PanelImport.tsx): the twelfth gate. It shows a 28px icon at the right end of the 'Add document' row
 * of every collection panel. Clicking it opens the dialog at the end of `<body>` (import/dialogHost.tsx).
 *
 * - **Only in builds whose manifest has `identity`** (`hasGoogleApiPermission`; every build has it since 2026-10-21
 *   (1.4.14), `GOOGLE_API_RELEASE` in scripts/google-api-release.mjs). Without that permission it does nothing.
 * - **How it attaches: no style of a console element is changed.** The 'Add document' button is as wide as the whole
 *   row (289.5×40), so there is no free space next to it, and the click and auxclick listeners are on its host
 *   (measured). So our host becomes the **next sibling** of that host (`append: 'after'`) with a height of 0, and the
 *   button inside floats up onto the right end of the row (the same x as the ⋮ of the header;
 *   `:host(firexport-firestore-panel-import)` in style.scss). As a next sibling, our click does not bubble up to the
 *   console's 'Add document'.
 * - **The shadow root is closed** (2026-10-12), so that the page cannot find our button and click it. The button also
 *   checks `isUserGesture`.
 * - **A 500ms loop** (the same shape as the read meter tab and editor builder gates). When that row is drawn anew (on
 *   selecting another document, on the next page of the list, after closing the console's 'Add document' dialog) could
 *   not be measured. If it attached only on URL changes, it would stay gone after a redraw without a URL change (the
 *   known limitation of the copy icon). On every turn it finds the anchor of each path and attaches when the next
 *   sibling is not our host, takes down detached hosts including their React root, and removes paths that dropped out
 *   of the URL's list. It attaches **only when the screen shows exactly that path** (`findPanelShowing`; going back
 *   changes only the URL).
 * - On leaving the Data tab (Panel view), it removes all icons and stops the loop. **The dialog is not removed**,
 *   because the user may be in the middle of writing (the dialog lives separately).
 * - **It mirrors the hover of the console's row** (`followRowHover`, 2026-10-13): it adds mouseenter and mouseleave to
 *   the anchor and removes them when the host is removed or the anchor changes (even when the host is still right after
 *   the new row: then the host stays and only the listeners move to the new row).
 *
 * The watching is not awaited (`Promise.all` in the entry point, for the same reason as the editor app gate).
 */
export const checkAndRenderFirestorePanelImport: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!hasGoogleApiPermission()) {
    return
  }

  if (!isPanelImportPage(newUrl)) {
    removePanelImportShadows()
    return
  }

  if (isWatchingPanelImport) {
    return
  }

  isWatchingPanelImport = true

  watchPanelImport(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingPanelImport = false
    })
}

/**
 * A URL that can be Panel view: the Data tab and not the query builder. The editor screen (MongoDB-compatible) has no
 * `f7e-panel`, so it drops out at the anchor.
 */
function isPanelImportPage(url: URL): boolean {
  const { isDataTab, isQueryView } = readDataTabGate(url)

  return isDataTab && !isQueryView
}

async function watchPanelImport(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  while (!ctx.isInvalid && isPanelImportPage(new URL(location.href))) {
    await ensurePanelImports(ctx)

    await new Promise((resolve) => setTimeout(resolve, PIPELINE_WATCH_INTERVAL_MS))
  }

  removePanelImportShadows()
}

async function ensurePanelImports(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  const targets = readPanelCollectionPaths(new URL(location.href))
  const paths = new Set(targets.map((target) => target.path))

  // INFO: Hosts that the console detached (it drew the panel anew) and those of paths that dropped out of the URL's
  // list are taken down first, including their React root.
  for (const [path, mounted] of panelImports) {
    if (!paths.has(path) || mounted.shadow.shadowHost?.isConnected === false) {
      removePanelImportShadow(path)
    }
  }

  for (const target of targets) {
    const anchor = findAddDocumentRow(target.path)

    // The screen does not show exactly this path (after going back, for example), so an attached one is removed too.
    // Importing into the wrong collection is a silent data error.
    if (anchor === null) {
      removePanelImportShadow(target.path)
      continue
    }

    const mounted = panelImports.get(target.path)

    if (mounted !== undefined && anchor.nextElementSibling === mounted.shadow.shadowHost) {
      // Our host is still right behind, but the row is another element: the console drew only that row anew in place.
      // (This was not measured. WXT's `append: 'after'` inserts after the comment nodes that follow the row, so it
      // happens when the redraw inserts before those comments.) The host stays, and only the hover listeners move to
      // the new row. If they stayed on the old row, `data-row-hover` would remain on, or the hover of the new row would
      // not be mirrored.
      if (mounted.anchor !== anchor) {
        mounted.release()
        mounted.anchor = anchor
        mounted.release = followRowHover(anchor, mounted.shadow.shadowHost)
      }

      continue
    }

    // The place is there, but what comes right after it is not our host for this path. The old one (left somewhere
    // else) is removed and a new one attached. The hover listeners of the old anchor are removed with it
    // (`removePanelImportShadow`).
    removePanelImportShadow(target.path)

    if (anchor.nextElementSibling?.localName === PANEL_IMPORT_NAME) {
      anchor.nextElementSibling.remove()
    }

    await mountPanelImport(ctx, target, anchor)
  }
}

async function mountPanelImport(
  ctx: Parameters<CheckAndRender>[2],
  target: { path: string; collectionId: string },
  anchor: Element,
): Promise<void> {
  const shadow = await createShadowRootUi(ctx, {
    name: PANEL_IMPORT_NAME,
    mode: 'closed',
    position: 'inline',
    anchor,
    append: 'after',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(
        <FeatureHost features={['firestore/collection/import']}>
          <PanelImport collectionPath={target.path} collectionId={target.collectionId} />
        </FeatureHost>,
      )

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. It does not attach if in the meantime the user left Panel view, the path
  // dropped out of the URL, the console dropped that row or replaced it with another, or something else has attached
  // already (the same second check as in the other loop gates).
  const url = new URL(location.href)

  if (
    ctx.isInvalid ||
    !isPanelImportPage(url) ||
    !readPanelCollectionPaths(url).some((current) => current.path === target.path) ||
    !anchor.isConnected ||
    findAddDocumentRow(target.path) !== anchor ||
    anchor.nextElementSibling?.localName === PANEL_IMPORT_NAME ||
    panelImports.has(target.path)
  ) {
    shadow.remove()
    return
  }

  shadow.mount()

  panelImports.set(target.path, { shadow, anchor, release: followRowHover(anchor, shadow.shadowHost) })
}

/**
 * Mirrors the hover of the console's row onto our host (measured 2026-10-13, Chrome 155, dark and light). When the
 * mouse is over the 'Add document' row, the console puts a background of 6% primary on that button
 * (`rgba(var(--theme-color-primary-rgb), var(--theme-opacity-highlight))`, `.mat-mdc-button…:hover`; the dark card goes
 * from 33 to 39, 41, 45). Our circle and the cover over the overflowing label have the card background, so only that
 * part was left as a patch. So mouseenter and mouseleave of that row's host (the anchor, the same size as the button)
 * switch `data-row-hover` on our host on and off, and with that attribute style.scss puts the same layer on the circle
 * and the cover.
 *
 * **It only reads**: no style or attribute of a console element is changed, only the attribute of our own host. When
 * the mouse comes onto our icon, the console's row is no longer hovered (our host is not a descendant of the anchor, so
 * mouseleave arrives), and then the icon's own hover circle appears. The returned function removes the listeners and
 * turns the attribute off.
 */
function followRowHover(anchor: Element, host: HTMLElement): () => void {
  const enter = () => {
    host.setAttribute(ROW_HOVER_ATTRIBUTE, '')
  }
  const leave = () => {
    host.removeAttribute(ROW_HOVER_ATTRIBUTE)
  }

  // If the mouse is already over that row at the moment of attaching (the console drew the row anew), mouseenter does
  // not come again.
  if (anchor.matches(':hover')) {
    enter()
  }

  anchor.addEventListener('mouseenter', enter)
  anchor.addEventListener('mouseleave', leave)

  return () => {
    anchor.removeEventListener('mouseenter', enter)
    anchor.removeEventListener('mouseleave', leave)
    leave()
  }
}

/**
 * The 'Add document' host of the collection panel that shows exactly that path. null when the screen does not show the
 * path or the row does not exist.
 */
function findAddDocumentRow(path: string): Element | null {
  return findPanelShowing(path)?.querySelector(ADD_DOCUMENT_ROW) ?? null
}

function removePanelImportShadow(path: string): void {
  const mounted = panelImports.get(path)

  mounted?.release()
  mounted?.shadow.remove()
  panelImports.delete(path)
}

function removePanelImportShadows(): void {
  for (const mounted of panelImports.values()) {
    mounted.release()
    mounted.shadow.remove()
  }

  panelImports.clear()
}

// INFO: The gates' checks of "this very moment". The point is that they read location and not the newUrl they were
// given: newUrl is the URL from when the gate was entered, and it can be stale after the anchor polling.
function isQueryBuilderNow(): boolean {
  const { isDataTab, isQueryView } = readDataTabGate(new URL(location.href))

  // INFO: Even when the URL says query builder, it is not the query builder if the Enterprise editor is on the screen
  // (measured 2026-09-24). When switching from the Standard query builder to an Enterprise database, the console
  // **carries along** `?view=query-view&scopeName=…&query=…`. The editor on that screen has an `h2.title` too, so
  // without this check the app for the query builder attached to the editor (it really did).
  return isDataTab && isQueryView && !isPipelineEditorOnScreen()
}

/**
 * Whether the query editor of the Enterprise edition is on the screen. The Standard edition does not have this element
 * (see the comment on the editor gate).
 */
export function isPipelineEditorOnScreen(): boolean {
  return document.querySelector('f7e-single-panel-data-explorer') !== null
}

function isPanelDocNow(key: string): boolean {
  const url = new URL(location.href)
  const { isDataTab, isQueryView } = readDataTabGate(url)

  return isDataTab && !isQueryView && panelKeyOfTargets(url, readPanelDocumentPaths(url)) === key
}

function isPanelGoToNow(key: string): boolean {
  const url = new URL(location.href)
  const { isDataTab, isQueryView } = readDataTabGate(url)

  return isDataTab && !isQueryView && panelKeyOfTargets(url, readPanelCollectionPaths(url)) === key
}

/**
 * Whether there is **at least one** attached host and **all** of them have come off the document. The console detached
 * them when it removed the panel. When none was attached (still being drawn, or skipped because the screen does not
 * show the path) this is false, and that case stays "the same screen" as before. When the host is unknown (it cannot be
 * said for certain that it came off), it counts as not detached.
 */
function areAllDetached(shadows: ShadowRootContentScriptUi<any>[]): boolean {
  return shadows.length > 0 && shadows.every((shadow) => shadow.shadowHost?.isConnected === false)
}

// INFO: The URL measured for Panel view has no view parameter at all (docs/console-export-survey.md). Even if another
// value is attached, for example on returning from the query view, a Data tab that is not the query builder is Panel
// view, so Panel view is decided as "view is not query-view". Since 2026-09-24 `editor-view` (the Enterprise query
// editor) is excluded too. The console adding `view=panel-view` at the toggle was also seen that day.
//
// **The screen comes before the URL** (2026-10-27, `dataViewOnScreen`). The console carries `view` along when the
// database changes: Standard query builder → Enterprise keeps `view=query-view` (measured 2026-09-24), and Enterprise
// editor → Standard opens **Panel view** with `view=editor-view` still there (2026-10-27, seen in a screen recording
// and measured). While only the URL was looked at, the quick query row did not appear in the filter card of that Panel
// view (nor did the menu item that changes the Document ID), and the document icons and go-to controls did not appear
// in the Enterprise Panel view.
export function readDataTabGate(url: URL) {
  const isFirebaseConsole = url.host === 'console.firebase.google.com'
  // INFO: The parts have to be **in their place** (2026-10-06, dataRouteIndex in util.ts). It used to pass when the
  // four names were anywhere, so the Rules and Indexes tabs of a database named `data` (`…/databases/data/rules`) were
  // read as the Data tab.
  const isFirestoreDataTab = dataRouteIndex(url.pathname.split('/')) >= 0
  const view = dataViewOnScreen() ?? dataViewOfUrl(url)

  return {
    isDataTab: isFirebaseConsole && isFirestoreDataTab,
    isQueryView: view === 'query',
    // INFO: The query editor of the Enterprise edition (2026-09-24). It is **not** Panel view. The console's toggle row
    // stays as it is, so the editor is told apart here to keep the Panel view controls from attaching to it. The editor
    // in MongoDB-compatible mode cannot be told by the URL (view is missing or carried along). When it is on the
    // screen, it is the editor here too.
    isEditorView: view === 'editor',
  }
}

type DataView = 'query' | 'editor' | 'panel'

/**
 * The view of the Data tab that is on the screen: the query builder (`f7e-query-view`), the editor
 * (`f7e-single-panel-data-explorer`: Native and MongoDB-compatible), Panel view (`f7e-multiple-panel-data-viewer`:
 * Standard and Native). When there is none (still being drawn on the first load, or not the Data tab) it is null, and
 * the URL decides. When the gates run (WXT's locationchange comes after `navigatesuccess`), the new view is already
 * there. Measured 2026-10-27: with the Panel ↔ query builder toggle, the Panel → editor toggle, and the database
 * changes query builder → Enterprise and editor → Standard, only the element of the new view was there at
 * `navigatesuccess` every time (the old view was already gone).
 */
function dataViewOnScreen(): DataView | null {
  if (document.querySelector('f7e-query-view') !== null) {
    return 'query'
  }

  if (isPipelineEditorOnScreen()) {
    return 'editor'
  }

  return document.querySelector('f7e-multiple-panel-data-viewer') !== null ? 'panel' : null
}

function dataViewOfUrl(url: URL): DataView {
  const view = url.searchParams.get('view')

  return view === 'query-view' ? 'query' : view === 'editor-view' ? 'editor' : 'panel'
}

// INFO: Each gate waits for a different anchor. For the app of the query view it is the title ("Query results",
// `h2.title`), and for the document controls the ⋮ box in the header of a document panel. The latter cannot be found
// with one selector (first the right panel has to be picked, and there must be as many as documents), so a function is
// accepted. The thrown message has to carry the name: if several places failed with the same text, the log alone would
// not tell which screen is broken.
//
// The 60 seconds are time **while the tab is visible** (2026-12-21). In a hidden tab the console draws less and timers
// slow down, so counting that time would make the console change detection report things that did not happen. With
// `miss`, a final failure to find the anchor is reported as a console change, but only when `stillHere()` is true (if
// the user left in the meantime, it is normal).
async function waitForAnchor(
  find: string | (() => Element | null),
  label = String(find),
  miss?: { point: 'anchor_timeout:query_title' | 'anchor_timeout:panel_header'; stillHere: () => boolean },
): Promise<void> {
  const resolveAnchor = typeof find === 'string' ? () => document.querySelector(find) : find
  const name = typeof find === 'string' ? find : label

  await new Promise<void>((resolve, reject) => {
    let failCount = 0

    const interval = setInterval(() => {
      const anchor = resolveAnchor()

      if (anchor) {
        clearInterval(interval)
        resolve()
        return
      }

      if (failCount > 600) {
        clearInterval(interval)

        if (miss?.stillHere()) {
          reportConsoleMiss(miss.point)
        }

        reject(new Error(`timeout for finding anchor: ${name}`))
        return
      }

      if (document.visibilityState === 'visible') {
        failCount += 1
      }
    }, 100)
  })
}
