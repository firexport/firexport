import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { latestPipelineRun, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import {
  flattenPlan,
  isPipelineExplainOnScreen,
  localLatencyMsOf,
  localLatencyTextOf,
  pipelineExplainOf,
  planNodeDetail,
  readDurationMs,
  readPipelineExplain,
} from '../entrypoints/app.content/firestore/pipelineExplain'

// **This is a regression test.** It covers the "Query explain" text of the Enterprise query editor (2026-10-22,
// firestore/pipelineExplain.ts; docs/query-explain-visualization.md §11). It checks:
//  - The summary items (Returned, Read units, Data read, Rows scanned) and the execution tree (node name, depth,
//    attributes, rows returned, latency, own time, rows scanned) are read from measured fixtures.
//  - The own time of a leaf node is its `latency` as is, and `(local <1 ms)` counts as 0.5ms.
//  - The one-line summary of a node: the attributes that identify that node (for an index only `keys=[…]`; index IDs
//    are not shown, by design).
//  - Whether it is the same run as the text on screen: the console also draws the text as a text node joined without
//    line breaks (measured). The comparison removes whitespace.
//  - The run record (pipeline.ts) keeps the text of the last element of the response with it, and a failed run has no
//    explanation.
//
// The fixtures are `test/fixtures/execute-pipeline/` (raw responses measured 2026-09-24). The text with MajorSort and
// an index scan was made by hand (that shape was seen in the official "Query execution reference" and in a measurement
// of the Mongo editor the same day).
//
// **What this does not prove:** the future of a text that the official documentation says "may change", and trees whose
// nodes have several children, such as NestedLoopJoin and Concat (never seen; they are linked by depth alone).

function responseText(name: string): string {
  return readFileSync(join(process.cwd(), 'test/fixtures/execute-pipeline', `${name}.response.json`), 'utf8')
}

function explainTextOf(name: string): string {
  const chunks = JSON.parse(responseText(name)) as { explainStats?: { data?: { value?: string } } }[]
  const text = chunks.at(-1)?.explainStats?.data?.value

  if (typeof text !== 'string') {
    throw new Error(`no explain in ${name}`)
  }

  return text
}

function explainOf(name: string) {
  const explain = readPipelineExplain(explainTextOf(name))

  if (explain === null || explain.root === null) {
    throw new Error(`no explain tree in ${name}`)
  }

  return { explain, root: explain.root }
}

/** For each node: [depth and name, summary, rows returned, latency, own time, rows scanned]. */
function rows(name: string) {
  return flattenPlan(explainOf(name).root).map(({ node, depth }) => [
    `${'  '.repeat(depth)}${node.name}`,
    planNodeDetail(node),
    node.stats.recordsReturned,
    node.stats.latency,
    localLatencyTextOf(node),
    node.stats.recordsScanned,
  ])
}

describe('readPipelineExplain: measured responses', () => {
  it('Native aggregation: four summary items and Compute → HashAggregate → TableScan', () => {
    const { explain } = explainOf('native-aggregate')

    expect(explain).toMatchObject({ resultsReturned: 2, readUnits: 1, dataBytesRead: '732 B', rowsScanned: 6 })
    expect(rows('native-aggregate')).toEqual([
      ['Compute', null, 2, '9.44 ms', '<1 ms', null],
      ['  HashAggregate', null, 2, '9.42 ms', '<1 ms', null],
      ['    TableScan', '/fx_basic', 6, '9.14 ms', '9.14 ms', 6],
    ])
  })

  it('Native with 120 results (two chunks): 3 read units, and data read is the part before the parenthesis', () => {
    const { explain } = explainOf('native-fx-paging-two-chunks')

    expect(explain).toMatchObject({ resultsReturned: 120, readUnits: 3, dataBytesRead: '11.61 KiB', rowsScanned: 120 })
    expect(rows('native-fx-paging-two-chunks').map((row) => row[0])).toEqual(['Compute', '  Compute', '    TableScan'])
  })

  it('MongoDB compatibility: the same shape even without a query id', () => {
    const { explain } = explainOf('mongo-fx-bson')

    expect(explain).toMatchObject({ resultsReturned: 1, readUnits: 1, dataBytesRead: '388 B', rowsScanned: 1 })
    expect(rows('mongo-fx-bson')).toEqual([
      ['Compute', null, 1, '19.98 ms', '5.17 ms', null],
      ['  TableScan', '**/fx_bson', 1, '14.81 ms', '14.81 ms', 1],
    ])
  })

  it('separates the attributes of a node from its execution stats: source, order and output of TableScan are attributes', () => {
    const tableScan = flattenPlan(explainOf('native-aggregate').root).at(-1)?.node

    expect(tableScan?.attributes.map((attribute) => attribute.key)).toEqual([
      'source',
      'order',
      'output bindings',
      'output',
    ])
    expect(tableScan?.lines).toContain('records scanned: 6')
  })
})

describe('readPipelineExplain: hand-made shapes', () => {
  const text = [
    'Execution:',
    ' results returned: 35',
    ' query id: 7e7b37ea1a259d79',
    ' data bytes read: 24.58 KiB (25,175 B)',
    ' entity row scanned: 265',
    '',
    'Billing:',
    ' read units: 7',
    '',
    'Tree:',
    '• MajorSort',
    '|  fields: [$v_5 ASC]',
    '|  limit: 10',
    '|',
    '|  Execution:',
    '|   records returned: 35',
    '|   latency: 1.2 s (local 28.42 ms)',
    '|',
    '└── • IndexSeek',
    '       index: type=CollectionGroupIndex, id=CICAgOjXh4EK, keys=[user ASC, date_placed ASC, __key__ ASC]',
    '       records returned: 35',
    '       latency: 146.50 ms',
    '       records scanned: 265',
  ].join('\n')

  it('fields and limit of MajorSort, only keys for an index scan (the index ID is not shown), and execution stats are read even without an Execution heading', () => {
    const explain = readPipelineExplain(text)
    const [sort, seek] = flattenPlan(explain?.root ?? (null as never)).map(({ node }) => node)

    expect(explain).toMatchObject({ resultsReturned: 35, readUnits: 7, dataBytesRead: '24.58 KiB', rowsScanned: 265 })
    expect(planNodeDetail(sort as never)).toBe('[$v_5 ASC] · limit 10')
    expect(planNodeDetail(seek as never)).toBe('[user ASC, date_placed ASC, __key__ ASC]')
    expect(seek?.stats).toMatchObject({ recordsReturned: 35, recordsScanned: 265, latencyMs: 146.5 })
    expect(sort?.stats.latencyMs).toBe(1200)
    expect(localLatencyMsOf(sort as never)).toBeCloseTo(28.42, 6)
  })

  it('only the summary without a tree, and null when it is not a text', () => {
    expect(readPipelineExplain('Execution:\n results returned: 1\n')).toMatchObject({ resultsReturned: 1, root: null })
    expect(readPipelineExplain('')).toBeNull()
    expect(readPipelineExplain(null)).toBeNull()
  })

  it('a number that cannot be read is null and only that item is missing', () => {
    expect(readPipelineExplain('Execution:\n results returned: many\n\nBilling:\n read units: 2\n')).toMatchObject({
      resultsReturned: null,
      readUnits: 2,
    })
  })
})

describe('readDurationMs', () => {
  it.each([
    ['13.89 ms', 13.89],
    ['1.2 s', 1200],
    ['500 µs', 0.5],
    ['<1 ms', 0.5],
  ])('%s → %f', (value, ms) => {
    expect(readDurationMs(value)).toBeCloseTo(ms, 6)
  })

  it.each(['fast', '1.2 minutes', ''])('null for another shape: %s', (value) => {
    expect(readDurationMs(value)).toBeNull()
  })
})

describe('isPipelineExplainOnScreen: whether it is the same run as the text on screen', () => {
  const { explain } = explainOf('mongo-fx-bson')

  it('matches a text joined without line breaks, as the console does, and a text split into lines', () => {
    expect(isPipelineExplainOnScreen(explain.text.replace(/\n/g, ''), explain)).toBe(true)
    expect(isPipelineExplainOnScreen(`${explain.text.replace(/\n/g, '')}${explain.text}content_copy`, explain)).toBe(
      true,
    )
  })

  it('does not match when even one latency differs (another run)', () => {
    expect(isPipelineExplainOnScreen(explain.text.replace('19.98 ms', '19.99 ms'), explain)).toBe(false)
    expect(isPipelineExplainOnScreen(explainTextOf('native-aggregate'), explain)).toBe(false)
  })
})

describe('run record: keeps the text of the last element of the response', () => {
  const database = 'projects/firexport-test/databases/enter-mongo'

  it('a successful run has the text and it is read only once, and a failed run has no explanation', () => {
    saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: database,
        firestorePipelineStatus: 200,
        firestorePipelineText: responseText('mongo-fx-bson'),
      },
      null as never,
    )

    const run = latestPipelineRun(database)

    expect(run?.explainText).toBe(explainTextOf('mongo-fx-bson'))
    expect(pipelineExplainOf(run)).toBe(pipelineExplainOf(run))
    expect(pipelineExplainOf(run)?.readUnits).toBe(1)

    saveFirestorePipelineRun(
      { firestorePipelineDatabase: database, firestorePipelineStatus: 400, firestorePipelineText: '{}' },
      null as never,
    )

    expect(latestPipelineRun(database)?.explainText).toBeNull()
    expect(pipelineExplainOf(latestPipelineRun(database))).toBeNull()
    expect(pipelineExplainOf(undefined)).toBeNull()
  })
})
