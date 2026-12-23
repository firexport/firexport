import { aggregateChart } from './aggregate'
import type { ChartData } from './aggregate'
import { resolveSpec } from './recommend'
import type { ChartModel } from './source'
import { mergeLayers } from './spec'
import type { ChartSpec, SpecPatch } from './spec'

// One run + the settings layers → **what to draw** (2026-12-15, result charts). Shared by the chart area (ChartView)
// and by computing in advance (when the pointer enters the button; gate.tsx).
//
// Settings fall into two groups:
//
//   Items that change the values drawn    type · X · time unit · value · aggregation · split · sort · number shown · number of bins · stacking → fill in the rules again (`resolveSpec`) and aggregate again
//   Items that change only the look       direction · log · start at 0 · value labels · legend · axis names · title → the aggregated values stay the same
//
// So the settings and the aggregation are built once from the value group of the layers alone (a few are remembered per
// run), and the look group is put on top. Thousands of rows are not aggregated again for every character typed in the
// title. They are put on top the same way as in `complete` of recommend.ts (what the layer set, otherwise the default
// of the rules). Look items do not depend on each other or on the value items (only the default direction is decided by
// the value group, and that is already in the remembered settings).

export type DrawnChart = {
  /** The default chart of the rules: what is drawn when the layers are empty. */
  rule: ChartSpec
  /** The settings drawn on screen. */
  spec: ChartSpec
  data: ChartData
}

type Entry = { spec: ChartSpec; data: ChartData }

/** How many settings one run remembers. Enough for all of them when trying out the types back and forth. */
const MAX_ENTRIES = 8

const cache = new WeakMap<ChartModel, Map<string, Entry>>()

const DISPLAY_PATHS = [
  'orientation',
  'logScale',
  'zeroBase',
  'showValues',
  'legend',
  'axisNames',
  'title',
  'labels',
] as const

/** Splits a layer into the value group and the look group. */
function splitPatch(patch: SpecPatch): { values: SpecPatch; display: Partial<ChartSpec> } {
  const values: SpecPatch = { ...patch }
  const display: Partial<ChartSpec> = {}

  for (const path of DISPLAY_PATHS) {
    delete values[path]
  }

  if (patch.orientation !== undefined) {
    display.orientation = patch.orientation
  }

  if (patch.logScale !== undefined) {
    display.logScale = patch.logScale
  }

  if (patch.zeroBase !== undefined) {
    display.zeroBase = patch.zeroBase
  }

  if (patch.showValues !== undefined) {
    display.showValues = patch.showValues
  }

  if (patch.legend !== undefined) {
    display.legend = patch.legend
  }

  if (patch.axisNames !== undefined) {
    display.axisNames = patch.axisNames
  }

  if (patch.title !== undefined) {
    display.title = patch.title
  }

  if (patch.labels !== undefined) {
    display.labels = patch.labels
  }

  return { values, display }
}

/**
 * What to draw for that run with those layers. null for a result with nothing to draw (no candidates). For the same run
 * and the same value group it does not aggregate again.
 *
 * It can throw (the aggregation), so the caller wraps it.
 */
export function drawChart(model: ChartModel, ai: SpecPatch | null, user: SpecPatch): DrawnChart | null {
  const rule = model.candidates[0]?.spec

  if (rule === undefined) {
    return null
  }

  const { values, display } = splitPatch(mergeLayers(ai, user))
  const key = JSON.stringify(values)
  let entries = cache.get(model)

  if (entries === undefined) {
    entries = new Map()
    cache.set(model, entries)
  }

  let entry = entries.get(key)

  if (entry === undefined) {
    const spec = resolveSpec(rule, values, model.input)

    entry = { spec, data: aggregateChart(spec, model.input) }

    if (entries.size >= MAX_ENTRIES) {
      const oldest = entries.keys().next()

      if (oldest.done !== true) {
        entries.delete(oldest.value)
      }
    }
  } else {
    // Moves the one just used to the end: the least recently used is dropped first.
    entries.delete(key)
  }

  entries.set(key, entry)

  return { rule, spec: { ...entry.spec, ...display }, data: entry.data }
}
