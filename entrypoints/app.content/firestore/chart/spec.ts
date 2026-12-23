import { isMeasure } from './profile'
import type { TableProfile } from './profile'

// ChartSpec and its three layers (2026-12-15, result charts).
//
// There is one settings object: the rule engine, Gemini and the user all fill in the same `ChartSpec`, and the renderer
// draws from it alone. The state has three layers (`ChartState`), merged per item (`FieldPath`) as user > ai > rule
// (`mergeLayers`). An item the user changed goes into the user layer and is locked: neither a Gemini suggestion nor a
// rerun overwrites it. [Reset] empties the user layer.
//
// Decisions about the shape:
//
// - `column` is the text of a Firestore field path (`a.b`). The document ID and the document create and update times
//   are reserved names (`ID_COLUMN` and others in table.ts).
// - No column signature is used: the fields in the result differ from run to run, so a signature would be unstable. On
//   a rerun, rule is computed again, ai is kept if all the columns it references are still there, and for user only the
//   items that pointed to missing columns are cleared, with a notice (`pruneState`).
// - The checks are hand-written functions (Zod is not brought in), in this order: format (`readSpecPatch`) → columns
//   (`checkPatchColumns`) → guardrails (guard.ts).
// - The lock units include `y.agg`, `zeroBase`, `legend` and `axisNames`: one item of the settings panel is one lock
//   unit (the panel has separate value and aggregation items, and has 'Start at 0', 'Legend' and 'Axis names').
//
// Saving comes in stage 2. Until then this shape lives only in the tab's memory (it is not a contract).

export type ChartType = 'bar' | 'line' | 'area' | 'donut' | 'scatter' | 'kpi' | 'histogram'
export type Agg = 'none' | 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max'
export type TimeUnit = 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year'
export type SortOrder = 'x_asc' | 'x_desc' | 'y_asc' | 'y_desc'
export type StackMode = 'none' | 'stacked' | 'percent'
export type Orientation = 'vertical' | 'horizontal'
export type LegendPosition = 'top' | 'right' | 'hidden'

export const CHART_TYPES: readonly ChartType[] = ['bar', 'line', 'area', 'donut', 'scatter', 'kpi', 'histogram']
export const AGGS: readonly Agg[] = ['none', 'sum', 'avg', 'count', 'count_distinct', 'min', 'max']
export const TIME_UNITS: readonly TimeUnit[] = ['hour', 'day', 'week', 'month', 'quarter', 'year']
export const SORT_ORDERS: readonly SortOrder[] = ['x_asc', 'x_desc', 'y_asc', 'y_desc']
export const STACK_MODES: readonly StackMode[] = ['none', 'stacked', 'percent']
export const ORIENTATIONS: readonly Orientation[] = ['vertical', 'horizontal']
export const LEGEND_POSITIONS: readonly LegendPosition[] = ['top', 'right', 'hidden']

/** One value (Y). If `column` is null, it is the row count. */
export type SpecValue = { column: string | null; agg: Agg }

export type ChartSpec = {
  version: 1
  type: ChartType
  /** Not present for a number (KPI) or a histogram. */
  x?: { column: string; timeUnit?: TimeUnit }
  /** 1 to 8. */
  y: SpecValue[]
  series?: { column: string; topN: number }
  sort: SortOrder
  limit?: { topN: number; groupRest: boolean }
  /** Number of histogram bins. Automatic if missing. */
  bins?: number
  stack: StackMode
  orientation: Orientation
  logScale: boolean
  zeroBase: boolean
  showValues: boolean
  legend: LegendPosition
  axisNames: boolean
  title?: string
  labels?: { x?: string; y?: string }
}

/** Lock unit = one item of the settings panel. */
export type FieldPath =
  | 'type'
  | 'x.column'
  | 'x.timeUnit'
  | 'y'
  | 'y.agg'
  | 'series.column'
  | 'series.topN'
  | 'sort'
  | 'limit'
  | 'bins'
  | 'stack'
  | 'orientation'
  | 'logScale'
  | 'zeroBase'
  | 'showValues'
  | 'legend'
  | 'axisNames'
  | 'title'
  | 'labels'

export const FIELD_PATHS: readonly FieldPath[] = [
  'type',
  'x.column',
  'x.timeUnit',
  'y',
  'y.agg',
  'series.column',
  'series.topN',
  'sort',
  'limit',
  'bins',
  'stack',
  'orientation',
  'logScale',
  'zeroBase',
  'showValues',
  'legend',
  'axisNames',
  'title',
  'labels',
]

/**
 * The items one layer has set. A missing key means not set, while null for `series.column` means the split was **turned
 * off**.
 *
 * `y` is the value columns (null is the row count) and `y.agg` the aggregation: a single aggregation is used for all
 * values, and an array has one per value (for when the rules aggregate only ratio measures with the average).
 */
export type SpecPatch = {
  type?: ChartType
  'x.column'?: string
  'x.timeUnit'?: TimeUnit
  y?: (string | null)[]
  'y.agg'?: Agg | Agg[]
  'series.column'?: string | null
  'series.topN'?: number
  sort?: SortOrder
  limit?: { topN: number; groupRest: boolean }
  bins?: number
  stack?: StackMode
  orientation?: Orientation
  logScale?: boolean
  zeroBase?: boolean
  showValues?: boolean
  legend?: LegendPosition
  axisNames?: boolean
  title?: string
  labels?: { x?: string; y?: string }
}

export type LayerName = 'rule' | 'ai' | 'user'

export type AiLayer = {
  patch: SpecPatch
  /** The one-line reason written by Gemini. */
  rationale: string
}

export type ChartState = {
  /** Computed again from the profile every time. */
  rule: ChartSpec
  ai: AiLayer | null
  /** Items the user changed = locked items. */
  user: SpecPatch
}

export const MAX_VALUES = 8
export const MAX_SERIES_TOP = 20
export const MAX_BINS = 50
export const MAX_TITLE_LENGTH = 80
export const MAX_LABEL_LENGTH = 40

/**
 * Cuts text at `max` characters, counted in code points (so that a character written in two units, such as an emoji, is
 * not cut in half and left broken).
 */
export function cutText(text: string, max: number): string {
  return text.length <= max ? text : Array.from(text).slice(0, max).join('')
}

/** Complete settings → a layer that sets all of them (a spec from Gemini, or a chosen alternative chip). */
export function patchOfSpec(spec: ChartSpec): SpecPatch {
  const patch: SpecPatch = {
    type: spec.type,
    y: spec.y.map((value) => value.column),
    'y.agg': spec.y.map((value) => value.agg),
    'series.column': spec.series?.column ?? null,
    sort: spec.sort,
    stack: spec.stack,
    orientation: spec.orientation,
    logScale: spec.logScale,
    zeroBase: spec.zeroBase,
    showValues: spec.showValues,
    legend: spec.legend,
    axisNames: spec.axisNames,
  }

  if (spec.x !== undefined) {
    patch['x.column'] = spec.x.column

    if (spec.x.timeUnit !== undefined) {
      patch['x.timeUnit'] = spec.x.timeUnit
    }
  }

  if (spec.series !== undefined) {
    patch['series.topN'] = spec.series.topN
  }

  if (spec.limit !== undefined) {
    patch.limit = spec.limit
  }

  if (spec.bins !== undefined) {
    patch.bins = spec.bins
  }

  if (spec.title !== undefined) {
    patch.title = spec.title
  }

  if (spec.labels !== undefined) {
    patch.labels = spec.labels
  }

  return patch
}

/** Whether that layer has set that item. */
export function hasPath(patch: SpecPatch | null | undefined, path: FieldPath): boolean {
  return patch !== null && patch !== undefined && Object.hasOwn(patch, path)
}

/** Which layer an item came from, for the 'Auto' and 'Gemini' marks of the settings panel (no mark means the user). */
export function originOf(state: Pick<ChartState, 'ai' | 'user'>, path: FieldPath): LayerName {
  return hasPath(state.user, path) ? 'user' : hasPath(state.ai?.patch, path) ? 'ai' : 'rule'
}

/**
 * Merges the three layers per item: user > ai > rule. `y` is replaced as a whole. What it returns is **only the items
 * set by the user and Gemini** (rule is filled in again on top of them: `resolveSpec` in recommend.ts computes the
 * defaults that depend on the choice again).
 */
export function mergeLayers(ai: SpecPatch | null | undefined, user: SpecPatch): SpecPatch {
  return { ...(ai ?? {}), ...user }
}

// ---------------------------------------------------------------------------
// Format check: reads JSON from outside (Gemini's answer) into a layer
// ---------------------------------------------------------------------------

export type SpecReadResult = { ok: true; patch: SpecPatch } | { ok: false; errors: string[] }

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null
}

function intIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null
}

/**
 * Reads a value from outside (JSON in the shape of ChartSpec) into a layer. This is the **format check**. It reads only
 * the keys that are present, and if a present key has the wrong shape, it fails (it is not dropped silently: applying
 * half of a malformed answer would show a chart different from what Gemini suggested as its 'suggestion'). `type` is
 * required.
 *
 * `auto` in `x.timeUnit` means 'not set'. If `column` in `y` is null, it is the row count.
 */
export function readSpecPatch(value: unknown): SpecReadResult {
  const errors: string[] = []

  if (!isRecord(value)) {
    return { ok: false, errors: ['spec is not an object'] }
  }

  const patch: SpecPatch = {}
  const type = oneOf(value.type, CHART_TYPES)

  if (type === null) {
    errors.push('type')
  } else {
    patch.type = type
  }

  if (value.x !== undefined && value.x !== null) {
    if (!isRecord(value.x) || typeof value.x.column !== 'string' || value.x.column === '') {
      errors.push('x.column')
    } else {
      patch['x.column'] = value.x.column

      if (value.x.timeUnit !== undefined && value.x.timeUnit !== null && value.x.timeUnit !== 'auto') {
        const unit = oneOf(value.x.timeUnit, TIME_UNITS)

        if (unit === null) {
          errors.push('x.timeUnit')
        } else {
          patch['x.timeUnit'] = unit
        }
      }
    }
  }

  if (value.y !== undefined) {
    if (!Array.isArray(value.y) || value.y.length < 1 || value.y.length > MAX_VALUES) {
      errors.push('y')
    } else {
      const columns: (string | null)[] = []
      const aggs: Agg[] = []

      for (const item of value.y) {
        const column = isRecord(item) ? item.column : undefined
        const agg = isRecord(item) ? oneOf(item.agg, AGGS) : null

        if ((column !== null && (typeof column !== 'string' || column === '')) || agg === null) {
          errors.push('y')
          break
        }

        columns.push(column)
        aggs.push(agg)
      }

      if (columns.length === value.y.length) {
        patch.y = columns
        patch['y.agg'] = aggs
      }
    }
  }

  if (value.series !== undefined) {
    if (value.series === null) {
      patch['series.column'] = null
    } else if (!isRecord(value.series) || typeof value.series.column !== 'string' || value.series.column === '') {
      errors.push('series.column')
    } else {
      patch['series.column'] = value.series.column

      if (value.series.topN !== undefined) {
        const topN = intIn(value.series.topN, 1, MAX_SERIES_TOP)

        if (topN === null) {
          errors.push('series.topN')
        } else {
          patch['series.topN'] = topN
        }
      }
    }
  }

  if (value.sort !== undefined) {
    const sort = oneOf(value.sort, SORT_ORDERS)

    if (sort === null) {
      errors.push('sort')
    } else {
      patch.sort = sort
    }
  }

  if (value.limit !== undefined && value.limit !== null) {
    const topN = isRecord(value.limit) ? intIn(value.limit.topN, 1, 1000) : null

    if (!isRecord(value.limit) || topN === null) {
      errors.push('limit')
    } else {
      patch.limit = { topN, groupRest: value.limit.groupRest !== false }
    }
  }

  if (value.bins !== undefined && value.bins !== null) {
    const bins = intIn(value.bins, 1, MAX_BINS)

    if (bins === null) {
      errors.push('bins')
    } else {
      patch.bins = bins
    }
  }

  if (value.stack !== undefined) {
    const stack = oneOf(value.stack, STACK_MODES)

    if (stack === null) {
      errors.push('stack')
    } else {
      patch.stack = stack
    }
  }

  if (value.orientation !== undefined) {
    const orientation = oneOf(value.orientation, ORIENTATIONS)

    if (orientation === null) {
      errors.push('orientation')
    } else {
      patch.orientation = orientation
    }
  }

  for (const key of ['logScale', 'zeroBase', 'showValues', 'axisNames'] as const) {
    const flag = value[key]

    if (flag === undefined) {
      continue
    }

    if (typeof flag !== 'boolean') {
      errors.push(key)
    } else {
      patch[key] = flag
    }
  }

  if (value.legend !== undefined) {
    const legend = oneOf(value.legend, LEGEND_POSITIONS)

    if (legend === null) {
      errors.push('legend')
    } else {
      patch.legend = legend
    }
  }

  if (value.title !== undefined && value.title !== null) {
    if (typeof value.title !== 'string') {
      errors.push('title')
    } else if (value.title.trim() !== '') {
      patch.title = cutText(value.title.trim(), MAX_TITLE_LENGTH)
    }
  }

  if (value.labels !== undefined && value.labels !== null) {
    if (!isRecord(value.labels)) {
      errors.push('labels')
    } else {
      const labels: { x?: string; y?: string } = {}

      for (const axis of ['x', 'y'] as const) {
        const label = value.labels[axis]

        if (label === undefined || label === null) {
          continue
        }

        if (typeof label !== 'string') {
          errors.push(`labels.${axis}`)
        } else if (label.trim() !== '') {
          labels[axis] = cutText(label.trim(), MAX_LABEL_LENGTH)
        }
      }

      if (labels.x !== undefined || labels.y !== undefined) {
        patch.labels = labels
      }
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, patch }
}

// ---------------------------------------------------------------------------
// Column check: are the referenced columns in the result, and are the columns in Y numeric
// ---------------------------------------------------------------------------

/** The names of the columns a layer references (without duplicates). */
export function columnsOfPatch(patch: SpecPatch): string[] {
  const columns = new Set<string>()

  if (patch['x.column'] !== undefined) {
    columns.add(patch['x.column'])
  }

  for (const column of patch.y ?? []) {
    if (column !== null) {
      columns.add(column)
    }
  }

  if (typeof patch['series.column'] === 'string') {
    columns.add(patch['series.column'])
  }

  return [...columns]
}

/**
 * Reads one aggregation for a value slot: from an array the one in that slot (the last one if there are not enough),
 * otherwise the single one.
 */
export function aggAt(agg: Agg | Agg[] | undefined, index: number): Agg | undefined {
  if (agg === undefined) {
    return undefined
  }

  return Array.isArray(agg) ? (agg[index] ?? agg.at(-1)) : agg
}

/**
 * Column check. Returns the list of what is wrong. Empty means it passed.
 *
 * - All referenced columns are in the result (an unused column, such as an array or mixed types, counts as missing).
 * - The columns in Y are numeric. The count and distinct count aggregations are exceptions (anything can be counted).
 */
export function checkPatchColumns(patch: SpecPatch, profile: TableProfile): string[] {
  const errors: string[] = []

  for (const column of columnsOfPatch(patch)) {
    const found = profile.byKey.get(column)

    if (found === undefined || found.kind === 'unused') {
      errors.push(`unknown column: ${column}`)
    }
  }

  ;(patch.y ?? []).forEach((column, index) => {
    if (column === null) {
      return
    }

    const found = profile.byKey.get(column)
    const agg = aggAt(patch['y.agg'], index)

    if (
      found !== undefined &&
      found.kind !== 'unused' &&
      agg !== 'count' &&
      agg !== 'count_distinct' &&
      !isMeasure(found)
    ) {
      errors.push(`not a number: ${column}`)
    }
  })

  return errors
}

// ---------------------------------------------------------------------------
// After a rerun: items that pointed to missing columns
// ---------------------------------------------------------------------------

/** An item in a layer that pointed to a missing column. `column` is the name of that column. */
export type DroppedItem = { path: 'x.column' | 'y' | 'series.column'; column: string }

function isUsable(profile: TableProfile, column: string): boolean {
  const found = profile.byKey.get(column)

  return found !== undefined && found.kind !== 'unused'
}

/**
 * Clears only the items of a layer that pointed to missing columns. Returns what was cleared; for the user layer, the
 * chart gives a notice ("No status field — split cleared").
 *
 * Items that depend on the column are cleared with it: without X the time unit means nothing, nor does the aggregation
 * without the value, nor the number of splits without the split.
 */
export function prunePatch(patch: SpecPatch, profile: TableProfile): { patch: SpecPatch; dropped: DroppedItem[] } {
  const next: SpecPatch = { ...patch }
  const dropped: DroppedItem[] = []
  const x = next['x.column']

  if (x !== undefined && !isUsable(profile, x)) {
    dropped.push({ path: 'x.column', column: x })
    delete next['x.column']
    delete next['x.timeUnit']
  }

  if (next.y !== undefined) {
    const missing = next.y.filter((column): column is string => column !== null && !isUsable(profile, column))

    if (missing.length > 0) {
      for (const column of missing) {
        dropped.push({ path: 'y', column })
      }

      delete next.y
      delete next['y.agg']
    }
  }

  const series = next['series.column']

  if (typeof series === 'string' && !isUsable(profile, series)) {
    dropped.push({ path: 'series.column', column: series })
    delete next['series.column']
    delete next['series.topN']
  }

  return { patch: dropped.length > 0 ? next : patch, dropped }
}

/**
 * The state after a rerun. The caller computes rule anew and puts it in. ai is kept if **all** the columns it
 * references are still there, and dropped otherwise. For user, only the items that pointed to missing columns are
 * cleared (`dropped` is that list).
 */
export function pruneState(
  state: Pick<ChartState, 'ai' | 'user'>,
  profile: TableProfile,
): { ai: AiLayer | null; user: SpecPatch; dropped: DroppedItem[] } {
  const ai = state.ai !== null && prunePatch(state.ai.patch, profile).dropped.length === 0 ? state.ai : null
  const user = prunePatch(state.user, profile)

  return { ai, user: user.patch, dropped: user.dropped }
}
