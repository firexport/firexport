import type { PipelineRun } from './pipeline'

// "Query explain" of the Enterprise query editor (Native mode pipelines and MongoDB-compatible mode; 2026-10-22: the
// visualization of the query builder is added here too, docs/query-explain-visualization.md §11).
//
// The result card of the editor is **the same component** as in the query builder:
// `f7e-data-table > … > f7e-data-table-explain-tab-content > fire-code-block` (measured the same day, in both modes).
// What differs is the content. The query builder has the `explainMetrics` JSON; the editor has
// `explainStats.data.value` of the last element of the response, which is **text for people to read**. The console
// draws that text as is. Its shape (from the official "Query execution reference", four measured fixtures, and
// measurements of both modes the same day):
//
//   Execution:
//    results returned: 100
//    query id: 3e121a4e132b41e7          ← Native only. Mongo did not have it
//    data bytes read: 11.63 KiB (11,905 B)
//    entity row scanned: 100
//
//   Billing:
//    read units: 3
//
//   Tree:
//   • Compute
//   |  $out_1: map_set(…)
//   |  Execution:
//   |   records returned: 100
//   |   latency: 13.89 ms (local 1.36 ms)
//   └── • TableScan
//          source: /fx_paging
//          Execution:
//           records returned: 100
//           latency: 12.41 ms
//           records scanned: 100
//
// In the tree, the lowest (leaf) nodes read from storage and the work moves upward (per the documentation). A node line
// has `•`, and the column of that character is the depth. The official documentation also says that this text **may
// change** (the same caveat as for Query Explain on Standard). So lines that cannot be read are kept only as original
// text, and if a summary line cannot be read, only that item is left out. Nothing is thrown.

export type PlanNodeStats = {
  recordsReturned: number | null
  /** Verbatim (`13.89 ms`). */
  latency: string | null
  latencyMs: number | null
  /**
   * The text of the own time (`1.36 ms`, `<1 ms`). Leaf nodes have no `(local …)`: then this is null and `latency`
   * itself is the own time.
   */
  localLatency: string | null
  /** `<1 ms` counts as 0.5 (used only for the bar width). */
  localLatencyMs: number | null
  recordsScanned: number | null
}

export type PlanNode = {
  /** `TableScan`, `Compute` … (the text after `•` on the node line, verbatim). */
  name: string
  /**
   * The `key: value` lines of the node block that are not execution stats (`source`, `fields`, `index` …). When the
   * value continues on the following lines (`groups:`), the value is empty.
   */
  attributes: { key: string; value: string }[]
  stats: PlanNodeStats
  /** The original lines of the node block (without the tree-drawing characters in front). Used in the tooltip. */
  lines: string[]
  children: PlanNode[]
}

export type PipelineExplain = {
  /** The text of the response as is. It is used to check whether the text on screen is from the same run. */
  text: string
  resultsReturned: number | null
  readUnits: number | null
  /** The first part of `data bytes read` (`11.63 KiB`). */
  dataBytesRead: string | null
  rowsScanned: number | null
  /** The root of the tree. null if it could not be read. */
  root: PlanNode | null
}

/** The keys of a node block that are read as execution stats. The rest are attributes. */
const STAT_KEYS = new Set([
  'records returned',
  'latency',
  'records scanned',
  'data bytes read',
  'data bytes returned',
  'peak memory usage',
  'post-filtered rows',
])

const KEY_VALUE = /^([A-Za-z][A-Za-z _-]*):\s*(.*)$/
const NODE_LINE = /^([\s|│├└─]*)•\s+(.+)$/
const TREE_PREFIX = /^[\s|│├└─]*/
const DURATION = /^([\d.,]+)\s*(ms|s|µs|us)$/
const LATENCY = /^(.+?)(?:\s*\(local\s+(.+)\))?$/

/**
 * @internal Exported for tests only. Explain text of the editor → summary and tree. null if it is not a text. Does not
 * throw.
 */
export function readPipelineExplain(text: string | null | undefined): PipelineExplain | null {
  if (typeof text !== 'string' || !text.trim()) {
    return null
  }

  const lines = text.split('\n')
  const treeAt = lines.findIndex((line) => line.trim() === 'Tree:')
  const summary = new Map<string, string>()

  for (const line of treeAt === -1 ? lines : lines.slice(0, treeAt)) {
    const match = KEY_VALUE.exec(line.trim())

    if (match?.[1] !== undefined && match[2]) {
      summary.set(match[1], match[2])
    }
  }

  return {
    text,
    resultsReturned: readCount(summary.get('results returned')),
    readUnits: readCount(summary.get('read units')),
    dataBytesRead: summary.get('data bytes read')?.replace(/\s*\(.*\)$/, '') ?? null,
    rowsScanned: readCount(summary.get('entity row scanned')),
    root: treeAt === -1 ? null : readTree(lines.slice(treeAt + 1)),
  }
}

function readTree(lines: string[]): PlanNode | null {
  let root: PlanNode | null = null
  const stack: { node: PlanNode; column: number }[] = []

  for (const line of lines) {
    const nodeMatch = NODE_LINE.exec(line)

    if (nodeMatch?.[1] !== undefined && nodeMatch[2] !== undefined) {
      const column = nodeMatch[1].length
      const node: PlanNode = { name: nodeMatch[2].trim(), attributes: [], stats: emptyStats(), lines: [], children: [] }

      while (stack.length > 0 && (stack.at(-1)?.column ?? 0) >= column) {
        stack.pop()
      }

      const parent = stack.at(-1)?.node

      if (parent) {
        parent.children.push(node)
      } else if (root === null) {
        root = node
      } else {
        // A shape with two roots has never been seen. The second is put under the first root as a child (so that it is
        // not lost).
        root.children.push(node)
      }

      stack.push({ node, column })
      continue
    }

    const node = stack.at(-1)?.node
    const content = line.replace(TREE_PREFIX, '').trim()

    if (!node || !content || content === 'Execution:') {
      continue
    }

    node.lines.push(content)

    const match = KEY_VALUE.exec(content)

    if (match?.[1] === undefined || match[2] === undefined) {
      continue
    }

    const key = match[1].trim()
    const value = match[2].trim()

    if (STAT_KEYS.has(key)) {
      readStat(node.stats, key, value)
    } else {
      node.attributes.push({ key, value })
    }
  }

  return root
}

function emptyStats(): PlanNodeStats {
  return {
    recordsReturned: null,
    latency: null,
    latencyMs: null,
    localLatency: null,
    localLatencyMs: null,
    recordsScanned: null,
  }
}

function readStat(stats: PlanNodeStats, key: string, value: string): void {
  if (key === 'records returned') {
    stats.recordsReturned = readCount(value)
  } else if (key === 'records scanned') {
    stats.recordsScanned = readCount(value)
  } else if (key === 'latency') {
    const match = LATENCY.exec(value)
    const total = match?.[1]?.trim() ?? null
    const local = match?.[2]?.trim() ?? null

    stats.latency = total
    stats.latencyMs = total === null ? null : readDurationMs(total)
    stats.localLatency = local
    stats.localLatencyMs = local === null ? null : readDurationMs(local)
  }
}

/** `1,234` → 1234. Otherwise null. */
function readCount(value: string | undefined): number | null {
  if (value === undefined || !/^[\d,]+$/.test(value.trim())) {
    return null
  }

  const count = Number(value.trim().replace(/,/g, ''))

  return Number.isSafeInteger(count) ? count : null
}

/**
 * @internal Exported for tests only. `13.89 ms`, `1.2 s`, `<1 ms` (→ 0.5) → milliseconds. null if it cannot be read.
 */
export function readDurationMs(value: string): number | null {
  const lessThan = value.trim().startsWith('<')
  const match = DURATION.exec(value.trim().replace(/^</, '').trim())

  if (match?.[1] === undefined || match[2] === undefined) {
    return null
  }

  const amount = Number(match[1].replace(/,/g, ''))
  const unit = match[2]
  const ms = unit === 's' ? amount * 1000 : unit === 'ms' ? amount : amount / 1000

  if (!Number.isFinite(ms)) {
    return null
  }

  return lessThan ? ms / 2 : ms
}

/**
 * The own time of a node in milliseconds: `(local …)` if there is one, `latency` as is for a leaf node. null if
 * unknown.
 */
export function localLatencyMsOf(node: PlanNode): number | null {
  if (node.stats.localLatencyMs !== null) {
    return node.stats.localLatencyMs
  }

  return node.children.length === 0 ? node.stats.latencyMs : null
}

/** The text of a node's own time, by the same rule as `localLatencyMsOf`. */
export function localLatencyTextOf(node: PlanNode): string | null {
  if (node.stats.localLatency !== null) {
    return node.stats.localLatency
  }

  return node.children.length === 0 ? node.stats.latency : null
}

/**
 * The attributes to show in one line for each node (the ones that identify the node, from the node descriptions in the
 * official documentation). An empty array if there are none.
 */
const DETAIL_KEYS: { [name: string]: string[] } = {
  TableScan: ['source'],
  SequentialScan: ['index'],
  SeekingScan: ['index'],
  UniqueScan: ['index'],
  IndexSeek: ['index'],
  MajorSort: ['fields', 'limit'],
  Filter: ['expression'],
  Limit: ['limit'],
  Offset: ['offset'],
  HashAggregate: ['aggregations'],
  StreamAggregate: ['aggregations'],
  LookupById: ['foreign_datasource'],
  Unnest: ['expression'],
}

/**
 * @internal Exported for tests only. The one-line summary of a node: the values of the attributes that identify it. For
 * an index (`index: type=…, id=…, keys=[…]`) only `keys=[…]` is shown (index IDs are not shown, decided the same day).
 */
export function planNodeDetail(node: PlanNode): string | null {
  const parts: string[] = []

  for (const key of DETAIL_KEYS[node.name] ?? []) {
    const value = node.attributes.find((attribute) => attribute.key === key)?.value

    if (!value) {
      continue
    }

    parts.push(
      key === 'index' ? (/keys=(\[[^\]]*\])/.exec(value)?.[1] ?? value) : key === 'limit' ? `limit ${value}` : value,
    )
  }

  return parts.length > 0 ? parts.join(' · ') : null
}

/** The tree flattened from top to bottom, used with the depth of each row when drawing. */
export function flattenPlan(root: PlanNode): { node: PlanNode; depth: number }[] {
  const rows: { node: PlanNode; depth: number }[] = []
  const visit = (node: PlanNode, depth: number) => {
    rows.push({ node, depth })

    for (const child of node.children) {
      visit(child, depth + 1)
    }
  }

  visit(root, 0)

  return rows
}

/**
 * Whether the text the console drew in the "Query explain" tab belongs to this run. The console draws the text both as
 * one element per line and as a text node **joined without line breaks** (measured; for the former, `textContent` has
 * no line breaks). So **all whitespace is removed** from both, and the check is whether the whole text is contained.
 * The text holds numbers that differ per run (`query id`, the `latency` of each node), which is enough to identify it.
 * Mongo had no `query id`.
 */
export function isPipelineExplainOnScreen(codeText: string, explain: PipelineExplain): boolean {
  const compact = explain.text.replace(/\s+/g, '')

  return compact.length > 0 && codeText.replace(/\s+/g, '').includes(compact)
}

/**
 * Read only once per run: the gate asks every 500ms and on every DOM change. When the run object changes (a new run),
 * it is read again.
 */
const explainByRun = new WeakMap<PipelineRun, PipelineExplain | null>()

/** The explanation of that run. null for a failed run or a run without the text. */
export function pipelineExplainOf(run: PipelineRun | undefined): PipelineExplain | null {
  if (run === undefined || !run.ok) {
    return null
  }

  if (!explainByRun.has(run)) {
    explainByRun.set(run, readPipelineExplain(run.explainText))
  }

  return explainByRun.get(run) ?? null
}
