import { createShadowRootUi } from '#imports'
import type { ShadowRootContentScriptUi } from '#imports'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { isFeatureOn, subscribeFeatureSwitches } from '../../../../utils/featureSwitchStore'
import { currentProjectPlan, isProjectBlocked, subscribeProjectPlan } from '../../plan/projectPlan'
import type { CheckAndRender } from '../../type'
import { readDataTabGate } from '../checkAndRender'
import { subscribePipelineRuns } from '../pipeline'
import { discardQueryRun, subscribeQueryRun } from '../queryRun'
import { subscribeRealtimeRuns } from '../realtimeRun'
import { readResultPresence } from '../util'
import { ChartButton } from './ChartButton'
import { ChartView } from './ChartView'
import { renewChartGemini } from './gemini'
import type { TableProfile } from './profile'
import {
  readChartSource,
  readExpectedChartScope,
  readRealtimeChartSource,
  showChartSource,
  shownChartSource,
} from './source'
import type { ChartSource, ConsoleChartSurface } from './source'
import { alignChartScope, readChartScope, subscribeChartState } from './state'

/**
 * The result card of the query builder and of the Enterprise query editor (Native and MongoDB compatibility). The cards
 * of the two screens have the same shape (measured 2026-12-14 and 12-15):
 *
 *   f7e-data-table mat-card > mat-tab-group
 *     mat-tab-header                                  [Results] [Query explain]
 *     mat-tab-body.mat-mdc-tab-body-active > .mat-mdc-tab-body-content     ← body
 *       fire-canvas-bar.card-level > .fire-canvas-bar-container            ← header (16px margin) > header row (flex, 36px high)
 *         h2.title · [our Export] · span.canvas-bar-actions > fire-table-column-selector
 *       .horizontal-scroll-container > table
 *       mat-paginator
 *
 * The body and the header stay the same elements through a rerun. The column selector, the paginator and the rows are
 * created anew on every run. On the 'Query explain' tab the whole header goes away, and it is shown again on return.
 */
const SURFACES: readonly { surface: ConsoleChartSurface; card: string }[] = [
  { surface: 'query-builder', card: 'f7e-query-view f7e-data-table' },
  { surface: 'pipeline', card: 'f7e-single-panel-data-explorer f7e-data-table' },
]
const HEAD = 'fire-canvas-bar.card-level'
const HEAD_TITLE = 'h2.title'
/** Our Export in the header row (query builder · editor). The chart button goes right after it. */
const EXPORT_HOSTS = 'firexport-firestore-app, firexport-firestore-pipeline-app'
const TABS = 'mat-tab-header [role="tab"]'
const PAGINATOR = 'mat-paginator'
/**
 * What the console puts in the body instead of the paginator while loading (measured 2026-12-15: the table is one empty
 * row, and there is one tab).
 */
const SPINNER = ':scope > fire-spinner'

const BUTTON_NAME = 'firexport-firestore-chart-button'
const AREA_NAME = 'firexport-firestore-chart'

/**
 * The attribute set on the body while the chart is in view. The rules that hide the table, the paginator and the column
 * selector look at it.
 */
const HIDE_ATTR = 'data-firexport-chart'
const STYLE_ID = 'firexport-chart-style'

/**
 * The table and the paginator are hidden by clipping them to 1px **while still rendered**. With `display: none` the
 * text of the cells (`innerText`) changes, and so would the Export file (cells with spaces and line breaks). With
 * clipping, Export, paging and the console's updates stay as they are. The column selector belongs to the table and
 * means nothing while the chart is in view, so it is hidden with `display` (nothing reads its text).
 *
 * Why this is done with an attribute on the body and rules instead of writing on the elements directly: the column
 * selector, the paginator and the table are created anew on every run, and rules apply to new elements on the spot.
 */
const HIDE_STYLE = `
[${HIDE_ATTR}] > .horizontal-scroll-container,
[${HIDE_ATTR}] > ${PAGINATOR} {
  height: 1px !important;
  min-height: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  overflow: hidden !important;
  clip-path: inset(50%) !important;
}
[${HIDE_ATTR}] fire-table-column-selector {
  display: none !important;
}
`

const WATCH_INTERVAL_MS = 500

/** How many checks in a row it takes to count as a 'Real-time results' run (two ticks: 1 second). */
const REALTIME_TICKS = 2

/**
 * How long to wait for the record of a run after its result is shown. The record arrives **after** the console draws
 * the table (measured 2026-12-15, about 10ms: the message that carries the response is a task that comes after the
 * console's drawing). In a scope in the chart view the table is kept hidden meanwhile, so that a new result does not
 * flash as a table for one frame before turning into a chart. If there is still no record after this time (it is a run
 * we do not receive), the table is restored.
 */
const RECORD_GRACE_MS = 200

type Mounted = { root: Root }

/** The result card on screen now, and its parts. */
type Parts = {
  surface: ConsoleChartSurface
  card: Element
  /** The body of the results tab, the parent of the table and the paginator. */
  body: Element
  /** The result header. The chart area is attached at its end (below the header row). */
  head: Element
  /** The header row: title, Export, column selector. */
  row: Element
  title: Element
}

/**
 * Created once, then attached and removed as needed, because each creation has an await that loads the CSS (the same
 * reason as in the gate of the query explain card).
 */
let buttonUi: ShadowRootContentScriptUi<Mounted> | undefined
let areaUi: ShadowRootContentScriptUi<Mounted> | undefined
let creating: Promise<void> | null = null
let observer: MutationObserver | null = null
let observed: Element | null = null
/** The body that has the hiding attribute. Used to restore it. */
let hiddenBody: Element | null = null
let isSubscribed = false
let isWatching = false
/** The context the gate runs in. After it dies, nothing is checked again (`resync`). */
let watchedCtx: Parameters<CheckAndRender>[2] | null = null
let isSyncing = false
let isSyncAgain = false
/** How many checks in a row looked like 'Real-time results'. */
let realtimeTicks = 0
/** The last run greeted in the chart view. When a new result arrives, Gemini's failure line and chip are removed. */
let greetedRunKey: string | null = null
/** Whether loading was seen. From the moment it ends, the record is waited for. */
let wasLoading = false
/** The deadline for waiting for the record (`performance.now()`). 0 when not waiting. */
let graceUntil = 0
let graceTimer: ReturnType<typeof setTimeout> | null = null

/**
 * The chart of query results (2026-12-15): the **chart button** in the result header (ChartButton.tsx) and the **chart
 * area** shown in place of the table (ChartView.tsx). It is attached to the result cards of the query builder and of
 * the Enterprise query editor. Panel view is not covered, because it does not show query results.
 *
 * The button is shown only when there is a run record of the same run as the one on screen (`readChartSource` in
 * source.ts; none for a count or a failed run). The chart area is shown inside the result header, right below the
 * header row, when the view of that scope is the chart, and during that time the table, the paginator and the column
 * selector are hidden (`HIDE_STYLE`). The tab remembers the view and the settings per scope (state.ts), so it is still
 * the chart after a rerun or a visit to the 'Query explain' tab.
 *
 * **Attached without shifting the page**, the same way as the gate of the query explain card
 * (`checkAndRenderFirestoreQueryExplain` in checkAndRender.tsx):
 *
 * - Two shadow UIs are created once in advance, and attaching only calls the synchronous `mount()`. `onMount` draws
 *   with `flushSync`.
 * - A `MutationObserver` on the result card runs the check inside the very task in which the console changes the body
 *   (before paint), so a rerun result does not flash as a table for one frame before turning into a chart. The same
 *   check is called when the run record changes (it arrives just after the table, see below) and when the view or the
 *   plan changes.
 * - The 500ms tick creates the UI, moves the observer when the card is redrawn, and picks up missed changes.
 *
 * The check is a single function, `sync`, and it is synchronous. The run on screen is written to a store
 * (`showChartSource` in source.ts), which the button and the chart area read to draw. So the hosts are not attached
 * again when the run changes (React redraws).
 *
 * **'Real-time results' runs** (2026-12-15; at first the decision was not to draw them, and it was changed the same
 * day): they arrive through Listen, without `:runQuery`. realtimeRun.ts makes the record of that run from the Listen
 * responses, and when the result changes, a new version of the same run arrives and the chart is redrawn. They are told
 * apart by the screen: if the result card of the query builder has only one tab (no 'Query explain') and a paginator is
 * present, it is a real-time run (measured 2026-12-15: a 'Results only' run has one tab only while loading, and then
 * there is no paginator). When it looks like that, the record of that run is read (`readRealtimeChartSource` in
 * source.ts). The record of the earlier 'Results only' run is still there under the same URL key, and it is discarded
 * when two ticks in a row see it that way (`discardQueryRun` in queryRun.ts).
 *
 * **While loading** (from the click on Run until the response arrives; the console's spinner is in the body) the
 * console's screen is left as it is: the chart area is removed and the table is restored. The button stays as it was,
 * so that it does not flicker by disappearing and reappearing on every run (seen in the real console the same day).
 * When the response arrives, the check runs again within that task.
 *
 * **Once the result is shown, the record is waited for** (`RECORD_GRACE_MS`): the record of that run arrives only after
 * the console has drawn the table (about 10ms, measured the same day). So that the table does not show for one frame in
 * that gap, in a scope in the chart view the table is kept hidden from the moment loading ends until the record
 * arrives. If it does not arrive, the table is restored. The button stays as it was meanwhile, whatever the view, so
 * that in the table view too it is not removed and attached again when the query is changed and run (`awaitedRecord`).
 *
 * In a project blocked by the plan (plan/projectPlan.ts) the chart area is not shown: it is the table, as the console
 * draws it. The button is shown, and a click opens the pricing window.
 *
 * It watches the whole data tab (the card tells the screens apart; the MongoDB compatibility editor cannot be told
 * apart by URL). The watching is not awaited (the `Promise.all` in the entry point). Outside the data tab it removes
 * everything, disconnects the observer and stops.
 */
export const checkAndRenderFirestoreChart: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!readDataTabGate(newUrl).isDataTab) {
    stop()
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

/**
 * Checks again. Called by the subscriptions (run record, view, plan) and by the waiting deadline. Does not throw.
 *
 * **Does nothing after the context has died**: a content script orphaned by an extension update keeps receiving the
 * page's `message` events (the receiver in index.ts is a `window.addEventListener`). Run records arrive, and since the
 * subscriptions are never removed, they end up here. Without this guard, the old script's button would come back to
 * life on the next run (one more next to the new script's button). After leaving the data tab, `syncOnce` blocks it by
 * URL.
 */
function resync(): void {
  if (watchedCtx === null || watchedCtx.isInvalid) {
    return
  }

  try {
    observeCard()
    sync()
  } catch (e) {
    console.log(e)
  }
}

async function watch(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  watchedCtx = ctx

  if (!isSubscribed) {
    isSubscribed = true

    // Checks again on the spot when the run record changes (it arrives just after the console draws the table; for a
    // 'Real-time results' run a new version arrives every time the result changes), when the view or the settings
    // change (the button was clicked), or when the plan changes (the active project was chosen).
    subscribeQueryRun(resync)
    subscribeRealtimeRuns(resync)
    subscribePipelineRuns(resync)
    subscribeChartState(resync)
    subscribeProjectPlan(resync)
    subscribeFeatureSwitches(resync)
  }

  while (!ctx.isInvalid && isDataTabUrlNow()) {
    await ensureUi(ctx)
    observeCard()
    noteRealtime()
    sync()

    await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS))
  }

  stop()
}

function render(element: React.ReactNode) {
  return (shadowBody: HTMLElement): Mounted => {
    const container = document.createElement('div')
    container.id = 'root'
    shadowBody.append(container)

    const root = createRoot(container)

    // Draws synchronously to paint in the same frame. The side that attaches it (`sync`) calls mount after writing the
    // run on screen to the store.
    flushSync(() => {
      root.render(element)
    })

    return { root }
  }
}

async function ensureUi(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  if (buttonUi && areaUi) {
    return
  }

  creating ??= Promise.all([
    createShadowRootUi(ctx, {
      name: BUTTON_NAME,
      position: 'inline',
      // Looked up in the current header row at every attach: after our Export if it is there, otherwise after the title
      // (Export is attached right after the title, so even if it appears later the order is title · Export · chart).
      anchor: () => {
        const parts = findParts()

        return parts === null ? null : (parts.row.querySelector(EXPORT_HOSTS) ?? parts.title)
      },
      append: 'after',
      onMount: render(<ChartButton />),
      onRemove(mounted?: Mounted) {
        mounted?.root.unmount()
      },
    }),
    createShadowRootUi(ctx, {
      name: AREA_NAME,
      position: 'inline',
      anchor: () => findParts()?.head ?? null,
      // The end of the header, right below the header row.
      append: 'last',
      onMount: render(<ChartView />),
      onRemove(mounted?: Mounted) {
        mounted?.root.unmount()
      },
    }),
  ])
    .then(([button, area]) => {
      buttonUi = button
      areaUi = area
    })
    .finally(() => {
      creating = null
    })

  await creating
}

/**
 * The result card on screen now. Only while the body of the results tab is there (null while the 'Query explain' tab is
 * in view). The query builder and the editor are never on one screen together.
 */
function findParts(): Parts | null {
  for (const { surface, card: selector } of SURFACES) {
    const card = document.querySelector(selector)
    const head = card?.querySelector(HEAD) ?? null
    const title = head?.querySelector(HEAD_TITLE) ?? null
    const row = title?.parentElement ?? null
    const body = head?.parentElement ?? null

    if (card && head && title && row && body) {
      return { surface, card, body, head, row, title }
    }
  }

  return null
}

/** Attaches the observer to the result card. If the card was redrawn, it moves to the new card. */
function observeCard(): void {
  const card =
    SURFACES.map(({ card: selector }) => document.querySelector(selector)).find((found) => found !== null) ?? null

  if (card === observed) {
    return
  }

  observer?.disconnect()
  observed = card

  if (card === null) {
    return
  }

  observer ??= new MutationObserver(() => {
    try {
      sync()
    } catch (e) {
      console.log(e)
    }
  })
  // All we watch is the body, the table and the paginator being added and removed, so childList is enough.
  observer.observe(card, { childList: true, subtree: true })
}

/**
 * Whether the query builder's result looks like a 'Real-time results' run: there is only one tab, and a paginator is
 * present (header comment of the gate).
 */
function looksRealtime(parts: Parts): boolean {
  return (
    parts.surface === 'query-builder' &&
    parts.card.querySelectorAll(TABS).length === 1 &&
    parts.card.querySelector(PAGINATOR) !== null
  )
}

/**
 * Counted only on a tick (an observer callback may come while the console is still drawing). If it looks real-time
 * twice in a row, the old run record is discarded.
 */
function noteRealtime(): void {
  const parts = isDataTabUrlNow() ? findParts() : null

  if (parts === null || !looksRealtime(parts)) {
    realtimeTicks = 0
    return
  }

  realtimeTicks += 1

  if (realtimeTicks >= REALTIME_TICKS) {
    realtimeTicks = 0
    discardQueryRun()
  }
}

/**
 * The run that can be drawn from that card now. null if there is none, and then there is no button. If it looks like a
 * 'Real-time results' run, the record of that run (the Listen target) is read.
 */
function sourceOf(parts: Parts): ChartSource | null {
  const source = looksRealtime(parts) ? readRealtimeChartSource() : readChartSource(parts.surface)

  // The record has results but the console is drawing "no results", so it is not the run on screen (an empty table
  // whose result count cannot be read).
  if (source !== null && source.rowCount > 0 && readResultPresence(parts.surface) === 'empty') {
    return null
  }

  return source
}

/**
 * What should be on screen now: the button, and depending on the view the chart area and the hiding of the table. **It
 * is synchronous** (it has to finish before paint when called from an observer callback). If the UI does not exist yet
 * it does nothing; the tick calls it again after creating the UI. Changes we make ourselves (attaching a host, editing
 * a store) come back here too. If it is already running, it looks once more after it finishes.
 */
function sync(): void {
  if (isSyncing) {
    isSyncAgain = true
    return
  }

  isSyncing = true

  try {
    do {
      isSyncAgain = false
      syncOnce()
    } while (isSyncAgain)
  } finally {
    isSyncing = false
  }
}

function syncOnce(): void {
  const button = buttonUi
  const area = areaUi

  if (button === undefined || area === undefined) {
    return
  }

  // The chart is turned off (2026-12-20, utils/featureSwitches.ts): no button and no area, just the console's table.
  // The tick removes them on its next turn.
  if (!isFeatureOn('firestore/query/result-chart')) {
    wasLoading = false
    endGrace()
    detach()
    return
  }

  const parts = isDataTabUrlNow() ? findParts() : null

  if (parts !== null && parts.body.querySelector(SPINNER) !== null) {
    // Loading: leaves the console's screen as it is and does not touch the button that was in this row. It comes back
    // here when the response arrives.
    wasLoading = true
    endGrace()
    removeArea()
    keepButton(button, parts)

    return
  }

  if (wasLoading) {
    // The result was just shown. The record of that run arrives a little later.
    wasLoading = false
    graceUntil = performance.now() + RECORD_GRACE_MS
  }

  const source = parts === null ? null : sourceOf(parts)
  const awaited = parts !== null && source === null ? awaitedRecord(parts) : null

  if (parts !== null && awaited !== null) {
    // Until the record arrives, the button stays as it was. In a scope in the chart view the table is kept hidden too
    // (there is no chart area yet). After the deadline it checks again.
    removeArea()

    if (awaited === 'hidden') {
      hide(parts.body)
    }

    keepButton(button, parts)
    graceTimer ??= setTimeout(
      () => {
        graceTimer = null
        resync()
      },
      Math.max(0, graceUntil - performance.now()) + 1,
    )

    return
  }

  if (parts === null || source === null) {
    detach()
    return
  }

  endGrace()

  const scope = readChartScope(source.scope)
  // In a blocked project the chart does not appear on its own: it is the table, as the console draws it.
  const isChart = scope.view === 'chart' && source.rowCount > 0 && !isProjectBlocked(currentProjectPlan())

  if (isChart && scope.runKey !== source.runKey) {
    // A new run: settings that point to fields that are gone are cleared before drawing. The table model is built here
    // too (a scope in the chart view computes as soon as a result arrives).
    try {
      alignChartScope(source.scope, source.runKey, source.model().input.profile)
    } catch (e) {
      console.log(e)
    }
  }

  // The run on screen, which the button and the chart area read. Nothing happens if it is the same run.
  showChartSource(source)

  const shown = shownChartSource() ?? source

  if (isChart && greetedRunKey !== shown.runKey) {
    // A new result: Gemini's pending question and failure line for the previous result do not belong to this one. A
    // suggestion that was shown as a chip moves over if this result has all of its columns too.
    if (greetedRunKey !== null) {
      renewChartGemini(shown.scope, shown.runKey, profileOf(shown))
    }

    greetedRunKey = shown.runKey
  }

  if (!(button.mounted !== undefined && button.shadowHost.parentElement === parts.row)) {
    // After a visit to the 'Query explain' tab the console redraws the whole header. The React root of the detached
    // host is unmounted too, and it is attached to the new header.
    if (button.mounted !== undefined) {
      button.remove()
    }

    button.mount()
  }

  if (!isChart) {
    removeArea()
    return
  }

  if (!(area.mounted !== undefined && area.shadowHost.parentElement === parts.head)) {
    if (area.mounted !== undefined) {
      area.remove()
    }

    area.mount()
  }

  hide(parts.body)
}

/**
 * The profile of that run. For a scope in the chart view it was already computed above (the remembered one is read).
 * null if it cannot be built.
 */
function profileOf(source: ChartSource): TableProfile | null {
  try {
    return source.model().input.profile
  } catch (e) {
    console.log(e)

    return null
  }
}

/**
 * The result is shown but the record of that run is not there yet: is it worth waiting for? Only when loading has just
 * finished and the table has result rows (for a 'Real-time results' run it waits for the first version of that run). It
 * does not wait for a failed run, an empty result or a count (no record will come): null.
 *
 * Returns what to do with the table while waiting. If the scope of that screen is in the chart view (and the project is
 * not blocked), `'hidden'`: the table is kept hidden so that it does not show for one frame. If it is in the table
 * view, `'shown'`: the table is left as the console draws it and only the button stays as it was (measured 2026-12-15:
 * after changing and running the query, the record arrives about 2ms after the table is shown; removing the button and
 * attaching it again in that gap makes it flicker).
 */
function awaitedRecord(parts: Parts): 'hidden' | 'shown' | null {
  if (performance.now() >= graceUntil) {
    return null
  }

  const scope = readExpectedChartScope(parts.surface)

  if (scope === null || readResultPresence(parts.surface) !== 'rows') {
    return null
  }

  return readChartScope(scope).view === 'chart' && !isProjectBlocked(currentProjectPlan()) ? 'hidden' : 'shown'
}

function endGrace(): void {
  graceUntil = 0

  if (graceTimer !== null) {
    clearTimeout(graceTimer)
    graceTimer = null
  }
}

/** Leaves the button as it was. Removes it only if it was attached to a different row (of a header that is gone). */
function keepButton(button: ShadowRootContentScriptUi<Mounted>, parts: Parts): void {
  if (button.mounted !== undefined && button.shadowHost.parentElement !== parts.row) {
    button.remove()
  }
}

/**
 * Hides the table, the paginator and the column selector by setting an attribute on the body. If another body was
 * hidden, that one is restored first.
 */
function hide(body: Element): void {
  if (hiddenBody === body && body.hasAttribute(HIDE_ATTR)) {
    return
  }

  show()
  ensureStyle()
  body.setAttribute(HIDE_ATTR, '')
  hiddenBody = body
}

function show(): void {
  hiddenBody?.removeAttribute(HIDE_ATTR)
  hiddenBody = null
}

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) {
    return
  }

  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = HIDE_STYLE

  const parent = document.head ?? document.documentElement
  parent.append(style)
}

function removeArea(): void {
  if (areaUi?.mounted !== undefined) {
    areaUi.remove()
  }

  show()
}

/**
 * There is no run to draw: removes the button and the chart area and restores the table. A run set by the Script screen
 * is left alone (2026-12-16): on that screen the console empties the data area, so this gate cannot find a result card.
 * That screen clears its run when it is removed (jsQuery/JsQueryScreen.tsx).
 */
function detach(): void {
  removeArea()

  if (buttonUi?.mounted !== undefined) {
    buttonUi.remove()
  }

  if (shownChartSource()?.surface !== 'script') {
    showChartSource(null)
  }
}

function stop(): void {
  observer?.disconnect()
  observed = null
  realtimeTicks = 0
  wasLoading = false
  endGrace()
  detach()
}

/** Whether the current URL is the data tab (any view; the card tells the screens apart). */
function isDataTabUrlNow(): boolean {
  return readDataTabGate(new URL(location.href)).isDataTab
}

/** @internal For tests only: resets the gate's state. */
export function resetChartGate(): void {
  observer?.disconnect()
  observer = null
  observed = null
  hiddenBody = null
  buttonUi = undefined
  areaUi = undefined
  creating = null
  isSubscribed = false
  isWatching = false
  watchedCtx = null
  isSyncing = false
  isSyncAgain = false
  realtimeTicks = 0
  greetedRunKey = null
  wasLoading = false
  endGrace()
}
