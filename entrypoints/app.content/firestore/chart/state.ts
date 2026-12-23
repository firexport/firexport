import type { TableProfile } from './profile'
import { pruneState } from './spec'
import type { AiLayer, DroppedItem, FieldPath, SpecPatch } from './spec'

// The **view and chart settings** of each scope (2026-12-15, result charts).
//
// A scope is the unit of 'looking at the same thing': database + collection (group) for the query builder, the database
// for the query editor (source.ts makes the key). For each scope it holds whether the table or the chart is in view and
// two layers of settings (Gemini, user). The rule layer is not held; it is computed again from the result on every run.
//
// It lives only in the tab's memory. It stays through a rerun, a visit to the 'Query explain' tab and a visit to
// another collection, and a refresh goes back to the start (the table).
//
// Values are never mutated but made anew: the object `readChartScope` returns is the snapshot of `useSyncExternalStore`
// (the same state gives the same object).
//
// This file knows nothing about the DOM. It does not throw.

export type ChartViewMode = 'table' | 'chart'

export type ChartScope = {
  view: ChartViewMode
  ai: AiLayer | null
  /** Items the user changed = locked items. */
  user: SpecPatch
  /** The keys of the series (or donut slices) hidden in the legend. */
  hidden: readonly string[]
  /**
   * Items cleared because they are missing from the rerun result. The basis line shows a notice ("No status field —
   * split cleared"). It goes away on the next run or the user's next change.
   */
  dropped: readonly DroppedItem[]
  /** The run this state was last aligned to (`ChartSource.runKey`). null if it has not been aligned yet. */
  runKey: string | null
}

const EMPTY_SCOPE: ChartScope = { view: 'table', ai: null, user: {}, hidden: [], dropped: [], runKey: null }

/**
 * Items that change what the series are. When one of them changes, the keys of hidden series point to something else.
 */
const SERIES_PATHS: readonly FieldPath[] = ['type', 'x.column', 'y', 'y.agg', 'series.column', 'series.topN']

const scopes = new Map<string, ChartScope>()
const listeners = new Set<() => void>()

/**
 * Whether the settings panel is open. This is a preference of the tab, not of the scope (the chosen design starts with
 * it open).
 */
let panelOpen = true

/** The collapsible sections of the settings panel: Axis, Display. */
export type ChartSection = 'axis' | 'display'

const NO_SECTIONS: readonly ChartSection[] = []

/** The expanded sections. Like the panel, a preference of the tab (the chosen design starts with both collapsed). */
let openSections: readonly ChartSection[] = NO_SECTIONS

/**
 * The state of that scope. If there is none yet, the initial value (table view, empty layers); it returns the same
 * object.
 */
export function readChartScope(scope: string): ChartScope {
  return scopes.get(scope) ?? EMPTY_SCOPE
}

function write(scope: string, next: ChartScope): void {
  scopes.set(scope, next)
  notify()
}

/** Table ↔ chart. */
export function setChartView(scope: string, view: ChartViewMode): void {
  const current = readChartScope(scope)

  if (current.view === view) {
    return
  }

  write(scope, { ...current, view })
}

/**
 * The user changed an item, so that item is locked. `clear` is the items to clear from the user layer (the time unit
 * was set back to 'Auto', or X was changed and the old time unit means nothing any more).
 */
export function patchChartUser(scope: string, patch: SpecPatch, clear: readonly FieldPath[] = []): void {
  const current = readChartScope(scope)
  const user: SpecPatch = { ...current.user, ...patch }

  for (const path of clear) {
    delete user[path]
  }

  const touched = [...(Object.keys(patch) as FieldPath[]), ...clear]

  write(scope, {
    ...current,
    user,
    hidden: touched.some((path) => SERIES_PATHS.includes(path)) ? [] : current.hidden,
    dropped: [],
  })
}

/** [Reset]: empties the user layer. The Gemini layer stays as it is. */
export function resetChartUser(scope: string): void {
  const current = readChartScope(scope)

  if (Object.keys(current.user).length === 0) {
    return
  }

  write(scope, { ...current, user: {}, hidden: [], dropped: [] })
}

/** Replaces the Gemini layer: apply (a new layer) or undo (the previous layer or null). */
export function setChartAi(scope: string, ai: AiLayer | null): void {
  const current = readChartScope(scope)

  if (current.ai === ai) {
    return
  }

  write(scope, { ...current, ai, hidden: [] })
}

/** A legend item was clicked: hides that series or shows it again. */
export function toggleChartSeries(scope: string, key: string): void {
  const current = readChartScope(scope)

  write(scope, {
    ...current,
    hidden: current.hidden.includes(key) ? current.hidden.filter((item) => item !== key) : [...current.hidden, key],
  })
}

/**
 * Aligns the state of a scope to a new run: clears only the user items that pointed to missing columns (`dropped` is
 * that list), and keeps the Gemini layer only if all the columns it references are still there (`pruneState` in
 * spec.ts). Nothing happens for the same run, so it can be called on the drawing path (the gate's synchronous call).
 */
export function alignChartScope(scope: string, runKey: string, profile: TableProfile): void {
  const current = readChartScope(scope)

  if (current.runKey === runKey) {
    return
  }

  const pruned = pruneState({ ai: current.ai, user: current.user }, profile)
  const isSame = pruned.ai === current.ai && pruned.user === current.user && current.dropped.length === 0

  // If the layers are unchanged, subscribers are not notified; only the run key is written (there is nothing to
  // redraw).
  if (isSame) {
    scopes.set(scope, { ...current, runKey })
    return
  }

  write(scope, {
    ...current,
    ai: pruned.ai,
    user: pruned.user,
    hidden: pruned.dropped.length > 0 || pruned.ai !== current.ai ? [] : current.hidden,
    dropped: pruned.dropped,
    runKey,
  })
}

export function isChartPanelOpen(): boolean {
  return panelOpen
}

export function setChartPanelOpen(open: boolean): void {
  if (panelOpen === open) {
    return
  }

  panelOpen = open
  notify()
}

/** The expanded sections. The same state gives the same array. */
export function openChartSections(): readonly ChartSection[] {
  return openSections
}

export function toggleChartSection(section: ChartSection): void {
  openSections = openSections.includes(section)
    ? openSections.filter((item) => item !== section)
    : [...openSections, section]
  notify()
}

/**
 * Called when the state changes (view, layers, hidden series, panel). Calling the returned function stops listening.
 */
export function subscribeChartState(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (e) {
      // Even if one subscriber throws, the rest must be notified.
      console.log(e)
    }
  }
}

/** @internal For tests only. Not called at runtime. */
export function resetChartState(): void {
  scopes.clear()
  listeners.clear()
  panelOpen = true
  openSections = NO_SECTIONS
}
