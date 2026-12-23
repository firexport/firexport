// The explanation of one query builder run (Query Explain, 2026-10-22, docs/query-explain-visualization.md).
//
// The console always sends `explainOptions: { analyze: true }` with `:runQuery` of the query builder, and the last
// element of the response holds `explainMetrics` (measured 2026-10-20 and 10-22). Since the same day the result card
// has the tabs `Results | Query explain`, and "Query explain" draws that `explainMetrics` as raw JSON. This file makes
// the values that the summary card placed above it (QueryExplainCard.tsx) reads: response elements → explanation, and
// the one last run of this tab.
//
// ## What to trust
//
// The Query Explain documentation says that three fields **do not change**: `results_returned`, `execution_duration`
// and `read_operations`. If any of these cannot be read, there is no explanation (null). The contents of `debugStats`
// (scan counts, billing details) and `indexesUsed` are fields the documentation says **may change**, so if they cannot
// be read only that part is null and the card leaves out that line. The read meter (readOperationsOf in
// aggregationReads.ts) does not use `debugStats` for counting, and here too it is only shown, not used to correct
// numbers.
//
// ## Whether it is the same run
//
// The interceptor carries only `:runQuery` responses with a 2xx. Runs of COUNT (`:runAggregationQuery`) and field mask
// queries do not come here, so "the last run" is sometimes not the run on screen. So the card is attached only when the
// JSON text the console drew contains the text of this run's `executionDuration` (quotes included, down to the
// microseconds; `isExplainOnScreen`). The value differs per run, which is enough to identify it, and the JSON of the
// console does not have to be parsed.
//
// The functions in this file do not throw. The messages come from a listener without an origin check, so a wrong shape
// gives null.

/**
 * One field of an index. `mode` is usually `ASC` or `DESC`; an unknown word is kept verbatim. null if it cannot be
 * read.
 */
export type ExplainIndexField = { path: string; mode: string | null }

export type ExplainIndex = {
  /** `query_scope` verbatim (`Collection`, `Collection Group`, `Includes Ancestors`). null if there is none. */
  scope: string | null
  /** `properties` verbatim. The card shows this if it cannot be split into fields. */
  properties: string
  /** `(a ASC, b DESC, __name__ ASC)` split up. null if the shape differs. */
  fields: ExplainIndexField[] | null
}

export type ExplainBilling = {
  /**
   * The fields of `billing_details`: known ones first, then unknown ones in response order. Only values that could be
   * read as numbers.
   */
  items: { key: string; value: number }[]
  /**
   * `documents_billable + ⌈index_entries_billable ÷ 1000⌉ + min_query_cost + small_ops` equals `readOperations` and all
   * unknown fields are 0. All four runs of 2026-10-22 were like that. ⌈÷1000⌉ is the rule in the billing documentation
   * ("each batch of up to 1000 index entries").
   */
  isBalanced: boolean
}

export type QueryExplain = {
  /** 0 if missing: when there are no results, the field is absent altogether (proto3 JSON, measured 2026-10-22). */
  resultsReturned: number
  readOperations: number
  /**
   * The text of the wire verbatim (`0.007278s`). This text decides whether it is the same run as the JSON on screen.
   */
  executionDuration: string
  /** `executionDuration` in milliseconds. */
  durationMs: number
  /**
   * null if it cannot be read (a field that may change). There is no empty array: a query that runs without an index
   * has never been seen.
   */
  indexes: ExplainIndex[] | null
  /** The two scan counts of `debugStats`. null if either cannot be read. */
  scanned: { indexEntries: number; documents: number } | null
  /** `debugStats.billing_details`. null if it cannot be read. */
  billing: ExplainBilling | null
}

/** The fields named in the billing documentation. They are shown in this order. */
const KNOWN_BILLING_KEYS = ['documents_billable', 'index_entries_billable', 'min_query_cost', 'small_ops'] as const

/** The batch size for which index entries become one read (billing documentation). */
export const INDEX_ENTRIES_PER_READ = 1000

/** A proto3 JSON Duration: seconds with decimals, ending in `s`. */
const DURATION = /^(\d+)(?:\.(\d{1,9}))?s$/

/**
 * @internal Exported for tests only. The elements of a `:runQuery` response → the explanation of that run. null if
 * there is none or it cannot be read.
 *
 * It looks at the **last** element that holds `explainMetrics` (there was always one, in the last element). Even if a
 * value of a result document has a field of the same name, only `explainMetrics` of the element counts.
 */
export function readQueryExplain(elements: readonly unknown[]): QueryExplain | null {
  let metrics: unknown = null

  for (const element of elements) {
    const value =
      element !== null && typeof element === 'object' ? (element as { explainMetrics?: unknown }).explainMetrics : null

    if (value !== null && typeof value === 'object') {
      metrics = value
    }
  }

  if (metrics === null) {
    return null
  }

  const { planSummary, executionStats } = metrics as { planSummary?: unknown; executionStats?: unknown }

  if (executionStats === null || typeof executionStats !== 'object') {
    return null
  }

  const stats = executionStats as {
    resultsReturned?: unknown
    readOperations?: unknown
    executionDuration?: unknown
    debugStats?: unknown
  }

  const readOperations = readCount(stats.readOperations)
  const resultsReturned = stats.resultsReturned === undefined ? 0 : readCount(stats.resultsReturned)
  const executionDuration = typeof stats.executionDuration === 'string' ? stats.executionDuration : null
  const durationMs = executionDuration === null ? null : readDurationMs(executionDuration)

  if (readOperations === null || resultsReturned === null || executionDuration === null || durationMs === null) {
    return null
  }

  const debugStats =
    stats.debugStats !== null && typeof stats.debugStats === 'object'
      ? (stats.debugStats as Record<string, unknown>)
      : null

  const explain: QueryExplain = {
    resultsReturned,
    readOperations,
    executionDuration,
    durationMs,
    indexes: readIndexes(planSummary),
    scanned: readScanned(debugStats),
    billing: readBilling(debugStats?.billing_details, readOperations),
  }

  metricsTexts.set(explain, JSON.stringify(metrics, null, 2))

  return explain
}

/**
 * The raw `explainMetrics` of that run (JSON indented by 2 spaces), the same data the console draws in the tab. The ✦
 * of Query explain sends it to Gemini (explainGemini/).
 */
const metricsTexts = new WeakMap<QueryExplain, string>()

export function explainMetricsTextOf(explain: QueryExplain): string | null {
  return metricsTexts.get(explain) ?? null
}

/** An int64 of proto3 JSON comes as a string. Only non-negative safe integers. */
function readCount(value: unknown): number | null {
  const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value

  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null
}

/** @internal Exported for tests only. `0.007278s` → 7.278. null if it cannot be read. */
export function readDurationMs(duration: string): number | null {
  const match = DURATION.exec(duration)

  if (match === null) {
    return null
  }

  const seconds = Number(match[1])
  const fraction = match[2] === undefined ? 0 : Number(`0.${match[2]}`)

  return (seconds + fraction) * 1000
}

/**
 * Only the indexes used, from one `explainMetrics`. The query explain tab of the script (jsQuery/JsQueryExplain.tsx)
 * uses it for an explain that only looked at the plan without running, and for grouped rows (it reads even without
 * `executionStats`). null if it cannot be read.
 */
export function readPlanIndexes(metrics: unknown): ExplainIndex[] | null {
  return metrics !== null && typeof metrics === 'object'
    ? readIndexes((metrics as { planSummary?: unknown }).planSummary)
    : null
}

function readIndexes(planSummary: unknown): ExplainIndex[] | null {
  const indexesUsed =
    planSummary !== null && typeof planSummary === 'object'
      ? (planSummary as { indexesUsed?: unknown }).indexesUsed
      : null

  if (!Array.isArray(indexesUsed) || indexesUsed.length === 0) {
    return null
  }

  const indexes: ExplainIndex[] = []

  for (const index of indexesUsed) {
    const { properties, query_scope: scope } = (index ?? {}) as { properties?: unknown; query_scope?: unknown }

    if (typeof properties !== 'string' || !properties) {
      return null
    }

    indexes.push({
      scope: typeof scope === 'string' && scope ? scope : null,
      properties,
      fields: parseIndexProperties(properties),
    })
  }

  return indexes
}

/**
 * @internal Exported for tests only. `(bucket ASC, __name__ ASC)` → fields and directions. null if the shape differs.
 *
 * The assumption is that the console wraps a field name in backticks when it contains a comma or a space (the field
 * path rule of index definitions), so commas inside backticks do not split. That shape has never been observed in
 * practice. If the last word is not in capitals (`ASC`, `DESC`; it may be another word for an array index), the whole
 * text is taken as the field, without a direction.
 */
export function parseIndexProperties(properties: string): ExplainIndexField[] | null {
  const trimmed = properties.trim()

  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) {
    return null
  }

  const parts: string[] = []
  let current = ''
  let inBackticks = false

  for (const char of trimmed.slice(1, -1)) {
    if (char === '`') {
      inBackticks = !inBackticks
    }

    if (char === ',' && !inBackticks) {
      parts.push(current)
      current = ''
      continue
    }

    current += char
  }

  parts.push(current)

  const fields: ExplainIndexField[] = []

  for (const part of parts) {
    const field = part.trim()

    if (!field) {
      return null
    }

    const match = /^(.*\S)\s+([A-Z][A-Z_]*)$/.exec(field)

    const [, path, mode] = match ?? []

    fields.push(path === undefined || mode === undefined ? { path: field, mode: null } : { path, mode })
  }

  return fields
}

function readScanned(debugStats: Record<string, unknown> | null): QueryExplain['scanned'] {
  if (debugStats === null) {
    return null
  }

  const indexEntries = readCount(debugStats.index_entries_scanned)
  const documents = readCount(debugStats.documents_scanned)

  return indexEntries === null || documents === null ? null : { indexEntries, documents }
}

function readBilling(details: unknown, readOperations: number): ExplainBilling | null {
  if (details === null || typeof details !== 'object' || Array.isArray(details)) {
    return null
  }

  const values = new Map<string, number>()
  // If even one field is not a number, the shape has changed: show it, but do not fit it into the formula.
  let hasUnreadable = false

  for (const [key, raw] of Object.entries(details as Record<string, unknown>)) {
    const value = readCount(raw)

    if (value === null) {
      hasUnreadable = true
    } else {
      values.set(key, value)
    }
  }

  if (values.size === 0) {
    return null
  }

  const items: ExplainBilling['items'] = []

  for (const key of KNOWN_BILLING_KEYS) {
    const value = values.get(key)

    if (value !== undefined) {
      items.push({ key, value })
    }
  }

  for (const [key, value] of values) {
    if (!(KNOWN_BILLING_KEYS as readonly string[]).includes(key)) {
      items.push({ key, value })
    }
  }

  const known = (key: (typeof KNOWN_BILLING_KEYS)[number]) => values.get(key)
  const hasAllKnown = KNOWN_BILLING_KEYS.every((key) => known(key) !== undefined)
  const hasOnlyZeroUnknown = items.every(
    ({ key, value }) => (KNOWN_BILLING_KEYS as readonly string[]).includes(key) || value === 0,
  )
  const sum = hasAllKnown
    ? (known('documents_billable') ?? 0) +
      Math.ceil((known('index_entries_billable') ?? 0) / INDEX_ENTRIES_PER_READ) +
      (known('min_query_cost') ?? 0) +
      (known('small_ops') ?? 0)
    : null

  return { items, isBalanced: !hasUnreadable && hasOnlyZeroUnknown && sum === readOperations }
}

/**
 * @internal Exported for tests only. Whether the text the console drew in the "Query explain" tab belongs to this run.
 *
 * It does if the text contains `"0.007278s"` (quotes included). The console draws `executionDuration` exactly as in the
 * response (measured 2026-10-22: it was both in the element of each line and in the text node squeezed into one line).
 */
export function isExplainOnScreen(codeText: string, explain: QueryExplain): boolean {
  return codeText.includes(JSON.stringify(explain.executionDuration))
}

/**
 * The last query builder run of this tab. Each console tab runs its own content script, so there is one per tab.
 *
 * **There is no subscription.** The card draws the explanation it was given when attached, and when the run changes the
 * gate (checkAndRender.tsx) detaches it after the identity check and attaches a new one, so that the JSON on screen and
 * the card never talk about different runs, not even for a moment.
 */
let latest: QueryExplain | null = null

/**
 * A `:runQuery` response was received (the receiver in runQuery.ts). For a run without an explanation (a day when the
 * console leaves out analyze) it is cleared: the explanation of an old run is not kept. Does not throw.
 */
export function noteQueryExplain(elements: readonly unknown[]): void {
  latest = readQueryExplain(elements)
}

export function readLatestQueryExplain(): QueryExplain | null {
  return latest
}

// ## Type and collection of the indexes used (since 2026-10-22, like the table in the console's "Indexes" tab)
//
// `indexesUsed` of the explain has only the field text and the scope. **Index IDs are not shown** (decided the same
// day: the ID of a composite index is only in the list the console receives when the "Indexes" page is opened, so the
// column would be filled only in tabs that opened that page).
//
// **Automatic (single-field) and composite indexes are told apart by shape.** Just `__name__`, or one field plus
// `__name__` in the same direction, is an index that Firestore creates automatically for every field (the console shows
// it only under "Automatic index settings", without an ID). A composite index of that shape is assumed to be impossible
// to create (as far as we know Firestore rejects it as "an index that is not necessary"; not tested). With two or more
// fields it is a composite index (measured the same day: `(status ASC, total DESC, __name__ DESC)` had the same fields
// and directions as the `fx_basic` composite index in the console's Indexes tab). With an unknown direction word
// (arrays, vectors; never seen) it is unknown.

export type ExplainIndexKind = 'automatic' | 'composite' | 'unknown'

/** @internal Exported for tests only. The type of one index used. Does not throw. */
export function kindOfExplainIndex(index: ExplainIndex): ExplainIndexKind {
  const { fields } = index

  if (fields === null || fields.some((field) => field.mode !== 'ASC' && field.mode !== 'DESC')) {
    return 'unknown'
  }

  const [first, second] = fields

  if (fields.length === 1) {
    return first?.path === '__name__' ? 'automatic' : 'unknown'
  }

  if (fields.length === 2 && first?.path !== '__name__' && second?.path === '__name__' && second.mode === first?.mode) {
    return 'automatic'
  }

  return 'composite'
}

/**
 * @internal Exported for tests only. The collection (group) ID the query builder URL asks for, the same as the
 * "Collection ID" column of the console's index table. For `scopeType=collection` it is the last segment of the
 * `scopeName` path (`/bigcoll/n001/sub`), for `collection_group` it is `scopeName` as is. null if there is none.
 */
export function collectionIdOfQueryUrl(url: URL): string | null {
  const scopeName = url.searchParams.get('scopeName')

  if (!scopeName) {
    return null
  }

  const segments = scopeName.split('/').filter(Boolean)
  const collectionId = url.searchParams.get('scopeType') === 'collection_group' ? segments.join('/') : segments.at(-1)

  return collectionId || null
}
