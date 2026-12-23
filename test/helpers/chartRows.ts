import { NO_QUERY_SHAPE } from '../../entrypoints/app.content/firestore/chart/aggregate'
import type { ChartInput, QueryShape } from '../../entrypoints/app.content/firestore/chart/aggregate'
import { profileTable } from '../../entrypoints/app.content/firestore/chart/profile'
import { buildChartTable } from '../../entrypoints/app.content/firestore/chart/table'
import type { SourceRow, TableOptions } from '../../entrypoints/app.content/firestore/chart/table'
import type { ValueObj } from '../../entrypoints/app.content/firestore/value'

// Result rows for the result chart tests (2026-12-15, `SourceRow` in chart/table.ts). They are written as plain JS
// values and converted to Value JSON here. Timestamps and references, which plain values cannot express, are written
// with `at()` and `ref()`.

class Wire {
  constructor(readonly value: ValueObj) {}
}

/** A timestamp value: the ISO text (including the time zone) goes to the wire as is. */
export function at(iso: string): Wire {
  return new Wire({ timestampValue: iso })
}

/** A reference value: a document path (`users/a`). */
export function ref(path: string): Wire {
  return new Wire({ referenceValue: `projects/p/databases/(default)/documents/${path}` })
}

/** Passes Value JSON through as is (for coordinates, bytes and others without a plain value). */
export function wire(value: ValueObj): Wire {
  return new Wire(value)
}

export function chartValue(value: unknown): ValueObj {
  if (value instanceof Wire) {
    return value.value
  }

  if (value === null || value === undefined) {
    return { nullValue: null }
  }

  if (typeof value === 'string') {
    return { stringValue: value }
  }

  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  }

  if (typeof value === 'boolean') {
    return { booleanValue: value }
  }

  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(chartValue) } }
  }

  const fields: { [key: string]: ValueObj } = {}

  for (const [key, item] of Object.entries(value as { [key: string]: unknown })) {
    fields[key] = chartValue(item)
  }

  return { mapValue: { fields } }
}

type RowExtra = { name?: string | null; createTime?: string | null; updateTime?: string | null; cut?: number }

/**
 * One result row. Without a name given, it has no document name (like an aggregation result). Only tests that need the
 * document ID column pass `name`.
 */
export function chartRow(fields: { [key: string]: unknown }, extra: RowExtra = {}): SourceRow {
  const wireFields: { [key: string]: ValueObj } = {}

  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      wireFields[key] = chartValue(value)
    }
  }

  return {
    name: extra.name ?? null,
    fields: wireFields,
    createTime: extra.createTime ?? null,
    updateTime: extra.updateTime ?? null,
    cut: extra.cut ?? 0,
  }
}

/** Document results: every row gets a document name (`orders/d0`, `orders/d1` …). */
export function documentRows(fields: readonly { [key: string]: unknown }[], collection = 'orders'): SourceRow[] {
  return fields.map((item, index) =>
    chartRow(item, { name: `projects/p/databases/(default)/documents/${collection}/d${index}` }),
  )
}

/** Result rows → the input for rule suggestions and aggregation. */
export function chartInput(
  rows: readonly SourceRow[],
  query: Partial<QueryShape> = {},
  options: TableOptions = {},
): ChartInput {
  const table = buildChartTable(rows, options)

  return { table, profile: profileTable(table), query: { ...NO_QUERY_SHAPE, ...query } }
}

/** Plain fields → the input (result rows without document names). */
export function inputOf(fields: readonly { [key: string]: unknown }[], query: Partial<QueryShape> = {}): ChartInput {
  return chartInput(
    fields.map((item) => chartRow(item)),
    query,
  )
}
