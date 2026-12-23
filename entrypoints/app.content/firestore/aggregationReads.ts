// The number of billed reads that Google writes in a response (or that can be counted from it). Shared by Console usage
// (readMeter.ts: query builder, query editor) and scripts (jsQuery/counts.ts). Pure functions only.

/**
 * The billed reads of a `runAggregationQuery` response: 1 for every 1,000 index entries counted, at least 1. The
 * response does not say how many entries were read, but the value of `count` is that number. `countAliases` are the
 * aliases that are `count` in the request, so that an integer `sum` is not read as a count. When it is not given, every
 * integer is a count (the caller asked only for `count`). Without a `count` (only `sum` and `average`) it is 1, so it
 * **counts too few.** `skipped` is the `offset` of the query: skipped entries are reads too (measured 2026-12-17). When
 * nothing was counted, it is unknown how many were really skipped.
 */
export function aggregationReads(result: unknown, countAliases?: ReadonlySet<string>, skipped = 0): number {
  let counted = 0

  for (const entry of Array.isArray(result) ? result : []) {
    const fields = (entry as { result?: { aggregateFields?: unknown } } | null)?.result?.aggregateFields

    for (const [alias, value] of Object.entries(typeof fields === 'object' && fields !== null ? fields : {})) {
      if (countAliases !== undefined && !countAliases.has(alias)) {
        continue
      }

      const integer = Number((value as { integerValue?: unknown } | null)?.integerValue)

      if (Number.isSafeInteger(integer) && integer > counted) {
        counted = integer
      }
    }
  }

  return counted === 0 ? 1 : Math.ceil((counted + skipped) / 1000)
}

/**
 * The elements of a response → `explainMetrics.executionStats.readOperations` of that run. null if there is none.
 *
 * The console always sends `explainOptions: { analyze: true }` with the runQuery of the query builder (measured
 * 2026-10-20), and the last element of the response holds `explainMetrics`. This is the field that the Query Explain
 * documentation calls `read_operations` and describes as the total number of billed reads (that documentation says the
 * field does not change; it says that `debugStats` can change, so that is not used). It is an int64 in proto3 JSON, so
 * it arrives as text. If several elements have it, they are added up (this has never been seen). Even if a value of a
 * result document has the same text, only the `explainMetrics` of the elements is looked at.
 */
export function readOperationsOf(elements: readonly unknown[]): number | null {
  let total: number | null = null

  for (const element of elements) {
    const value = (element as { explainMetrics?: { executionStats?: { readOperations?: unknown } } } | null)
      ?.explainMetrics?.executionStats?.readOperations
    const operations = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value

    if (typeof operations === 'number' && Number.isSafeInteger(operations) && operations >= 0) {
      total = (total ?? 0) + operations
    }
  }

  return total
}

/**
 * The elements of a response → the read units of that run (the billing unit of the Enterprise edition). null if there
 * are none.
 *
 * The console always sends `explain_options.mode: analyze` with an editor run (measured 2026-09-24), and the last
 * element of the response carries human-readable text in `explainStats.data.value`. The `Billing:\n read units: N` in
 * it is **what that run was charged** (four fixtures: 1, 1, 1, 3). If several elements have it, they are added up (this
 * has never been seen). Only `explainStats` is looked at and not the whole raw text, so that the same text inside a
 * result value does not fool it.
 */
export function readUnitsOfChunks(chunks: readonly unknown[]): number | null {
  let total: number | null = null

  for (const chunk of chunks) {
    const value = (chunk as { explainStats?: { data?: { value?: unknown } } } | null)?.explainStats?.data?.value

    if (typeof value !== 'string') {
      continue
    }

    const digits = /read units:\s*([\d,]+)/.exec(value)?.[1]
    const units = digits === undefined ? Number.NaN : Number(digits.replace(/,/g, ''))

    if (Number.isSafeInteger(units)) {
      total = (total ?? 0) + units
    }
  }

  return total
}
