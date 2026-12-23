import type { Messages } from '../../../../utils/i18n/messages/en'
import type { ChartData, ChartInput } from './aggregate'
import { MAX_BAR_CATEGORIES, MAX_DONUT_SLICES, MAX_SERIES } from './guard'
import { columnName } from './labels'
import { columnChoices } from './recommend'
import {
  AGGS,
  CHART_TYPES,
  LEGEND_POSITIONS,
  MAX_TITLE_LENGTH,
  ORIENTATIONS,
  STACK_MODES,
  TIME_UNITS,
  cutText,
} from './spec'
import type { Agg, ChartSpec, ChartType, FieldPath, LegendPosition, SortOrder, SpecPatch, TimeUnit } from './spec'

// The items of the settings panel (2026-12-15, result charts): **what can be chosen** for the chart drawn now. The
// screen (ChartSettings.tsx) only draws this, and turning a chosen value into a piece to put on a layer also happens
// here (`patchOfChoice`). These are pure functions, so the tests read them without a screen.
//
// Items and their order:
//
//   Chart type · X axis · Time unit · Value · Aggregation · Split · Sort · Show · Stacking   +  [Axis] Direction · Log scale · Start at 0   +  [Display] Value labels · Legend · Title · Axis names
//
// Time unit appears only when X is time. **Items the type does not have are left out**: a number has no X, and a
// histogram has no aggregation. A histogram has 'Bins'. An item whose value is fixed is shown disabled: the sort of a
// time axis (X order), the stacking of a line (None).
//
// What the single 'Show' item refers to differs by chart (the defaults are bar 20, split 8, donut 6):
//
//   Donut                     number of slices (`limit`)
//   Bars with a category X    number of categories (`limit`)
//   Time X · scatter          number of series of the split (`series.topN`); without a split there is no item

export type PanelRowKey =
  | 'type'
  | 'x'
  | 'timeUnit'
  | 'y'
  | 'agg'
  | 'series'
  | 'sort'
  | 'top'
  | 'stack'
  | 'bins'
  | 'orientation'
  | 'logScale'
  | 'zeroBase'
  | 'showValues'
  | 'legend'
  | 'title'
  | 'axisNames'

export type PanelOption = { value: string; label: string }

type RowBase = {
  key: PanelRowKey
  /** The setting this item locks. The Auto and Gemini marks look at its layer. */
  path: FieldPath
  label: string
}

export type PanelRow =
  | (RowBase & { control: 'select'; value: string; options: PanelOption[]; disabled: boolean })
  | (RowBase & { control: 'switch'; value: boolean })
  | (RowBase & { control: 'text'; value: string; maxLength: number })

export type PanelModel = {
  main: PanelRow[]
  axis: PanelRow[]
  display: PanelRow[]
}

/** Nothing chosen ('None' for X and the split, 'Count' for the value, 'Auto' for the time unit and the bins). */
const NONE = ''
/** The option when there are several values: the values grouped by the rules or by Gemini, as they are. */
const MULTI = '\u0000multi'

const TOP_SLICES = [3, 4, 5, MAX_DONUT_SLICES]
const TOP_CATEGORIES = [5, 10, MAX_BAR_CATEGORIES]
const TOP_SERIES = [3, 5, MAX_SERIES]
const BIN_CHOICES = [5, 10, 20, 30, 50]

function select(
  key: PanelRowKey,
  path: FieldPath,
  label: string,
  value: string,
  options: PanelOption[],
  disabled = false,
): PanelRow {
  // If the current value is not among the options (a value set by Gemini), it is added at the end, because a select box
  // must always show its own value.
  const all = options.some((option) => option.value === value) ? options : [...options, { value, label: value }]

  return { key, path, label, control: 'select', value, options: all, disabled }
}

const columns = (keys: readonly string[]): PanelOption[] => keys.map((key) => ({ value: key, label: columnName(key) }))

/** What 'Show' refers to now. null if there is nothing to refer to. */
function topTarget(
  spec: ChartSpec,
  data: ChartData,
): { path: 'limit' | 'series.topN'; value: number; choices: number[] } | null {
  if (data.kind === 'donut') {
    return { path: 'limit', value: spec.limit?.topN ?? MAX_DONUT_SLICES, choices: TOP_SLICES }
  }

  if (data.kind === 'xy' && !data.x.isTime && data.x.column !== null && spec.limit !== undefined) {
    return { path: 'limit', value: spec.limit.topN, choices: TOP_CATEGORIES }
  }

  if ((data.kind === 'xy' || data.kind === 'scatter') && data.splitBy !== null && spec.series !== undefined) {
    return { path: 'series.topN', value: spec.series.topN, choices: TOP_SERIES }
  }

  return null
}

/**
 * The setting items of the chart drawn now. `title` is the title seen on screen (if the user did not write one, the one
 * built automatically; `chartTitle` in describe.ts).
 */
export function panelModel(
  t: Messages,
  spec: ChartSpec,
  data: ChartData,
  input: ChartInput,
  title: string,
): PanelModel {
  const p = t.resultChart.panel
  const choices = columnChoices(input)
  const { type } = spec
  const isXY = type === 'bar' || type === 'line' || type === 'area'
  const hasX = isXY || type === 'donut' || type === 'scatter'
  const isTimeX = data.kind === 'xy' && data.x.isTime
  const main: PanelRow[] = []

  main.push(
    select(
      'type',
      'type',
      t.resultChart.kindsTitle,
      type,
      CHART_TYPES.map((kind) => ({ value: kind, label: t.resultChart.kinds[kind] })),
    ),
  )

  if (hasX) {
    const options = columns(choices.x)

    // For bars without an X (the value columns are the categories), 'None' is the current value.
    main.push(
      select(
        'x',
        'x.column',
        p.x,
        spec.x?.column ?? NONE,
        spec.x === undefined ? [{ value: NONE, label: p.none }, ...options] : options,
      ),
    )
  }

  if (data.kind === 'xy' && data.x.isTime) {
    // Shows the unit drawn now. Choosing 'Auto' clears the unit the user set (the mark goes back to 'Auto').
    main.push(
      select('timeUnit', 'x.timeUnit', p.timeUnit, data.x.unit ?? NONE, [
        { value: NONE, label: p.auto },
        ...TIME_UNITS.map((unit) => ({ value: unit, label: p.units[unit] })),
      ]),
    )
  }

  const first = spec.y[0]
  const isCount = first === undefined || first.column === null
  const yOptions = columns(choices.y)

  // Count only for charts that count: scatter and histogram need a numeric field.
  if (type !== 'scatter' && type !== 'histogram') {
    yOptions.unshift({ value: NONE, label: t.resultChart.rowCount })
  }

  if (spec.y.length > 1) {
    yOptions.push({
      value: MULTI,
      label: spec.y
        .map((value) => (value.column === null ? t.resultChart.rowCount : columnName(value.column)))
        .join(', '),
    })
  }

  // When scatter or histogram is chosen for a result with no numeric field, there is no value to choose. 'None' is
  // shown disabled so that a single empty option does not appear.
  const hasValue = yOptions.length > 0

  main.push(
    select(
      'y',
      'y',
      p.value,
      spec.y.length > 1 ? MULTI : (first?.column ?? NONE),
      hasValue ? yOptions : [{ value: NONE, label: p.none }],
      !hasValue,
    ),
  )

  if (type !== 'scatter' && type !== 'histogram' && !isCount) {
    main.push(
      select(
        'agg',
        'y.agg',
        p.agg,
        first.agg,
        AGGS.map((agg) => ({ value: agg, label: aggLabel(t, agg) })),
      ),
    )
  }

  // Split: the column used as X is left out. Bars without an X have no axis to split.
  if (hasX && !(data.kind === 'xy' && data.x.column === null)) {
    main.push(
      select('series', 'series.column', p.series, spec.series?.column ?? NONE, [
        { value: NONE, label: p.none },
        ...columns(choices.series.filter((key) => key !== spec.x?.column)),
      ]),
    )
  }

  if (isXY) {
    const sorts: SortOrder[] = ['x_asc', 'y_asc', 'y_desc']

    // 'X order, reversed' is an option only when it is the current value (Gemini can set it). Normally there are three
    // options.
    if (spec.sort === 'x_desc') {
      sorts.splice(1, 0, 'x_desc')
    }

    main.push(
      select(
        'sort',
        'sort',
        p.sort,
        isTimeX ? 'x_asc' : spec.sort,
        sorts.map((sort) => ({ value: sort, label: sortLabel(t, sort) })),
        // A time axis has only time order.
        isTimeX,
      ),
    )
  }

  const top = topTarget(spec, data)

  if (top !== null) {
    const counts = top.choices.includes(top.value) ? top.choices : [...top.choices, top.value].sort((a, b) => a - b)

    main.push(
      select(
        'top',
        top.path,
        p.top,
        String(top.value),
        counts.map((count) => ({ value: String(count), label: p.topOf(count) })),
      ),
    )
  }

  if (isXY) {
    main.push(
      select(
        'stack',
        'stack',
        p.stack,
        type === 'line' ? 'none' : spec.stack,
        STACK_MODES.map((mode) => ({ value: mode, label: mode === 'none' ? p.none : p.stacks[mode] })),
        // Lines are not stacked (aggregate.ts). Stacking needs at least two series.
        type === 'line' || !(data.kind === 'xy' && data.series.length > 1),
      ),
    )
  }

  if (type === 'histogram') {
    const counts =
      spec.bins === undefined || BIN_CHOICES.includes(spec.bins)
        ? BIN_CHOICES
        : [...BIN_CHOICES, spec.bins].sort((a, b) => a - b)

    main.push(
      select('bins', 'bins', p.bins, spec.bins === undefined ? NONE : String(spec.bins), [
        { value: NONE, label: p.auto },
        ...counts.map((count) => ({ value: String(count), label: String(count) })),
      ]),
    )
  }

  const axis: PanelRow[] = []

  if (type === 'bar') {
    axis.push(
      select(
        'orientation',
        'orientation',
        p.orientation,
        spec.orientation,
        ORIENTATIONS.map((orientation) => ({
          value: orientation,
          label: orientation === 'vertical' ? p.vertical : p.horizontal,
        })),
      ),
    )
  }

  // Log scale and 'Start at 0' only for line and scatter. Bars and areas always start at 0 (cut-off bars exaggerate
  // differences).
  if (type === 'line' || type === 'scatter') {
    axis.push({ key: 'logScale', path: 'logScale', label: p.logScale, control: 'switch', value: spec.logScale })
    axis.push({ key: 'zeroBase', path: 'zeroBase', label: p.zeroBase, control: 'switch', value: spec.zeroBase })
  }

  const display: PanelRow[] = []

  if (type !== 'kpi' && type !== 'scatter') {
    display.push({
      key: 'showValues',
      path: 'showValues',
      label: p.showValues,
      control: 'switch',
      value: spec.showValues,
    })
  }

  if (hasX) {
    display.push(
      select(
        'legend',
        'legend',
        p.legend,
        spec.legend,
        LEGEND_POSITIONS.map((position) => ({ value: position, label: p.legends[position] })),
      ),
    )
  }

  display.push({
    key: 'title',
    path: 'title',
    label: p.title,
    control: 'text',
    value: title,
    maxLength: MAX_TITLE_LENGTH,
  })

  if (isXY || type === 'scatter' || type === 'histogram') {
    display.push({ key: 'axisNames', path: 'axisNames', label: p.axisNames, control: 'switch', value: spec.axisNames })
  }

  return { main, axis, display }
}

function aggLabel(t: Messages, agg: Agg): string {
  const p = t.resultChart.panel

  switch (agg) {
    case 'sum':
      return p.aggs.sum
    case 'avg':
      return p.aggs.avg
    case 'count':
      return p.aggs.count
    case 'count_distinct':
      return p.aggs.countDistinct
    case 'min':
      return p.aggs.min
    case 'max':
      return p.aggs.max
    default:
      return p.none
  }
}

function sortLabel(t: Messages, sort: SortOrder): string {
  const p = t.resultChart.panel

  switch (sort) {
    case 'x_desc':
      return p.sorts.xDesc
    case 'y_asc':
      return p.sorts.asc
    case 'y_desc':
      return p.sorts.desc
    default:
      return p.sorts.x
  }
}

/**
 * What the user chose: the piece to put on the layer, and the items to clear from it (back to automatic). null if
 * nothing changes.
 */
export type PanelChoice = { patch: SpecPatch; clear: FieldPath[] }

const isOneOf = <Value extends string>(values: readonly Value[], value: string): value is Value =>
  (values as readonly string[]).includes(value)

/**
 * The value chosen in one item → a piece of the layer. `spec` is the settings drawn now ('Show' carries over whether
 * the rest is grouped).
 */
export function patchOfChoice(row: PanelRow, value: string | boolean, spec: ChartSpec): PanelChoice | null {
  const set = (patch: SpecPatch): PanelChoice => ({ patch, clear: [] })
  const clear = (path: FieldPath): PanelChoice => ({ patch: {}, clear: [path] })

  if (typeof value === 'boolean') {
    switch (row.key) {
      case 'logScale':
        return set({ logScale: value })
      case 'zeroBase':
        return set({ zeroBase: value })
      case 'showValues':
        return set({ showValues: value })
      case 'axisNames':
        return set({ axisNames: value })
      default:
        return null
    }
  }

  switch (row.key) {
    case 'type':
      return isOneOf<ChartType>(CHART_TYPES, value) ? set({ type: value }) : null
    case 'x':
      return value === NONE ? clear('x.column') : set({ 'x.column': value })
    case 'timeUnit':
      return value === NONE
        ? clear('x.timeUnit')
        : isOneOf<TimeUnit>(TIME_UNITS, value)
          ? set({ 'x.timeUnit': value })
          : null
    case 'y':
      return value === MULTI ? null : set({ y: [value === NONE ? null : value] })
    case 'agg':
      return isOneOf<Agg>(AGGS, value) ? set({ 'y.agg': value }) : null
    case 'series':
      return set({ 'series.column': value === NONE ? null : value })
    case 'sort':
      return value === 'x_asc' || value === 'x_desc' || value === 'y_asc' || value === 'y_desc'
        ? set({ sort: value })
        : null
    case 'top': {
      const count = Number(value)

      if (!Number.isInteger(count) || count < 1) {
        return null
      }

      return row.path === 'limit'
        ? set({ limit: { topN: count, groupRest: spec.limit?.groupRest ?? true } })
        : set({ 'series.topN': count })
    }
    case 'stack':
      return isOneOf(STACK_MODES, value) ? set({ stack: value }) : null
    case 'bins': {
      if (value === NONE) {
        return clear('bins')
      }

      const count = Number(value)

      return Number.isInteger(count) && count >= 1 ? set({ bins: count }) : null
    }
    case 'orientation':
      return isOneOf(ORIENTATIONS, value) ? set({ orientation: value }) : null
    case 'legend':
      return isOneOf<LegendPosition>(LEGEND_POSITIONS, value) ? set({ legend: value }) : null
    case 'title': {
      const text = cutText(value, MAX_TITLE_LENGTH)

      // Erasing everything goes back to the automatically built title.
      return text.trim() === '' ? clear('title') : set({ title: text })
    }
    default:
      return null
  }
}
