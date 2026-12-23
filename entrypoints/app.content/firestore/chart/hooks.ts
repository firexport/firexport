import { useSyncExternalStore } from 'react'

import { shownChartSource, subscribeShownChartSource } from './source'
import type { ChartSource } from './source'
import { isChartPanelOpen, openChartSections, readChartScope, subscribeChartState } from './state'
import type { ChartScope, ChartSection } from './state'

// Hooks with which React reads the chart's two stores (the run on screen in source.ts, the scope state in state.ts)
// (2026-12-15, result charts). The stores know nothing about React: the gate (gate.tsx) reads and writes the same
// stores outside React.

/** The run on screen now. null if there is none. */
export function useShownChartSource(): ChartSource | null {
  return useSyncExternalStore(subscribeShownChartSource, shownChartSource, shownChartSource)
}

/** The view and the settings of that scope. */
export function useChartScope(scope: string): ChartScope {
  const read = () => readChartScope(scope)

  return useSyncExternalStore(subscribeChartState, read, read)
}

/** Whether the settings panel is open. */
export function useChartPanelOpen(): boolean {
  return useSyncExternalStore(subscribeChartState, isChartPanelOpen, isChartPanelOpen)
}

/** The sections expanded in the settings panel. */
export function useChartSections(): readonly ChartSection[] {
  return useSyncExternalStore(subscribeChartState, openChartSections, openChartSections)
}
