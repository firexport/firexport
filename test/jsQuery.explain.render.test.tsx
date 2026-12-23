/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { JsQueryExplain, explainCopyText } from '../entrypoints/app.content/firestore/jsQuery/JsQueryExplain'
import { countsOf } from '../entrypoints/app.content/firestore/jsQuery/counts'
import {
  MAX_EXPLAIN_ROWS,
  MAX_EXPLAIN_RUNS,
  NO_EXPLAINS,
  addExplainEntry,
  explainEntryOf,
} from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryExplains } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import { click, mountChart, unmountCharts } from './helpers/chartDom'
import { flushAsync } from './helpers/firestoreApp'

// **This is a regression test.** The `Query explain` tab of the script result card (2026-12-19, stage 2;
// firestore/jsQuery/JsQueryExplain.tsx). It is the spec of a new feature. It protects:
//  - One row per request: kind, path, conditions; returned, reads, time. The columns are named Billed reads and Server
//    time on Standard, Read units and Latency on Enterprise.
//  - Requests of the same shape are grouped into one row with `×N`. Expanding it shows one row per run (only those that
//    are held; the rest are `N more not shown`) and the indexes they used together.
//  - Expanding a request made only once shows the parts of the summary card: billing breakdown, scan counts and indexes
//    used. For a pipeline: data read, rows scanned and the execution tree.
//  - Rows without an explanation (documents, lists, classic queries on Enterprise, failures) do not expand and have no
//    copy button. A failed row carries the error text, and its numbers are `—`.
//  - The total appears only for two or more requests and adds up only the numbers visible in the cells.
//  - Copy: the original query explain of that row. Pressing it does not expand the row. A grouped row gives one array
//    (JSON) or the texts joined by blank lines (pipeline).
//
// The row data is real (explainRows.ts builds it from the SDK's request shapes and Google's response shapes). Only the
// clipboard is fake.
//
//  - Tracking (stage 3): `script_explain_expand` each time a row is expanded (none on collapse), and
//    `script_explain_copy` when the copy worked (none on failure).
//
// **What this does not prove:** the looks (SCSS), the tab and badge inside the result card
// (test/jsQuery.screen.render.test.tsx), adding the explanation to real requests and stripping it
// (test/jsQuery.runner.test.ts), and how it looks in the real console (checked in the dev browser).

const tracked = vi.hoisted(() => ({ tools: [] as unknown[][] }))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackConsoleTool: (...args: unknown[]) => tracked.tools.push(args),
}))

const BASE = 'https://firestore.googleapis.com/v1/projects/p/databases/%28default%29/documents'
const ROOT = 'projects/p/databases/(default)/documents'

type Request = Parameters<typeof explainEntryOf>[1]

const post = (path: string, body: unknown): Request => ({
  url: `${BASE}${path}?$alt=json%3Benum-encoding=int`,
  method: 'POST',
  headers: {},
  body: JSON.stringify(body),
})
const get = (path: string): Request => ({
  url: `${BASE}${path}?$alt=json%3Benum-encoding=int`,
  method: 'GET',
  headers: {},
})
const answer = (body: unknown, status = 200) => ({ status, headers: {}, body: JSON.stringify(body) })

const metrics = (returned: number, reads: number, entries: number) => ({
  planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(status ASC, __name__ ASC)' }] },
  executionStats: {
    resultsReturned: String(returned),
    executionDuration: '0.018s',
    readOperations: String(reads),
    debugStats: {
      index_entries_scanned: String(entries),
      documents_scanned: String(returned),
      billing_details: { documents_billable: String(reads), index_entries_billable: '0', min_query_cost: '0' },
    },
  },
})

const where = (value: string) => ({
  fieldFilter: { field: { fieldPath: 'status' }, op: 5, value: { stringValue: value } },
})
const QUERY = post(':runQuery', {
  structuredQuery: { from: [{ collectionId: 'orders' }], where: where('paid'), limit: 50 },
})
const QUERY_ANSWER = answer([{ document: {} }, { document: {}, explainMetrics: metrics(50, 50, 61) }])

const count = (parent: string) =>
  post(`/specialties/${parent}:runAggregationQuery`, {
    structuredAggregationQuery: {
      aggregations: [{ alias: 'n', count: {} }],
      structuredQuery: { from: [{ collectionId: 'workers' }] },
    },
  })
const countAnswer = (found: number) =>
  answer([
    {
      result: { aggregateFields: { n: { integerValue: String(found) } } },
      readTime: 't',
      explainMetrics: metrics(1, 1, found),
    },
  ])

const PIPELINE = post(':executePipeline', {
  structuredPipeline: { pipeline: { stages: [{ name: 'collection', args: [{ referenceValue: '/orders' }] }] } },
})
const STATS =
  'Execution:\n results returned: 5\n data bytes read: 9.21 KiB\n entity row scanned: 1,204\n\nBilling:\n read units: 41\n\nTree:\n• Compute\n|  Execution:\n|   records returned: 5\n|   latency: 14.21 ms (local <1 ms)\n'
const PIPELINE_ANSWER = answer([
  { results: [{}, {}, {}, {}, {}], executionTime: 't', explainStats: { data: { value: STATS } } },
])

const MISSING_INDEX = answer(
  [
    {
      error: {
        code: 400,
        message: 'The query requires an index. You can create it here: https://console.firebase.google.com/x',
        status: 'FAILED_PRECONDITION',
      },
    },
  ],
  400,
)

/** Adds the requests and responses to the rows in the order they were sent, exactly as a run does (runner.ts). */
function explainsOf(exchanges: [Request, ReturnType<typeof answer>][]): JsQueryExplains {
  return exchanges.reduce((explains, [request, response], index) => {
    const entry = explainEntryOf(index + 1, request, response, countsOf(request, response))

    return entry === null ? explains : addExplainEntry(explains, entry)
  }, NO_EXPLAINS)
}

async function show(explains: JsQueryExplains, isEnterprise: boolean | null = false, isRunning = false) {
  const { container } = await mountChart(
    <JsQueryExplain explains={explains} isEnterprise={isEnterprise} isRunning={isRunning} />,
  )

  return container
}

const texts = (root: ParentNode, selector: string) =>
  [...root.querySelectorAll(selector)].map((element) => element.textContent)
/** The cells of a row: kind, path, times, conditions, returned, reads, time. */
const rowOf = (item: Element) => ({
  kind: item.querySelector('.qx-kind')?.textContent ?? null,
  path: item.querySelector('.qx-path')?.textContent ?? null,
  times: item.querySelector('.qx-times')?.textContent ?? null,
  cond: item.querySelector('.qx-cond')?.textContent ?? null,
  nums: texts(must(item.querySelector(':scope > .qx-row')), '.qx-num'),
})
const items = (container: Element) => [...container.querySelectorAll('.qx-item')]
const opener = (item: Element) => item.querySelector<HTMLElement>(':scope > .qx-row[role="button"]')

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing element')
  }

  return value
}

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined)

  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

  return writeText
}

afterEach(async () => {
  await unmountCharts()
  vi.useRealTimers()
  tracked.tools = []
})

describe('header and empty tab', () => {
  it('shows `No queries sent` when no request was sent, and stays empty while running', async () => {
    const done = await show(NO_EXPLAINS)

    expect(done.querySelector('.jq-head')?.textContent).toBe('Query explain')
    expect(done.querySelector('.jq-none')?.textContent).toBe('No queries sent')
    expect(done.querySelector('.qx')).toBeNull()

    const running = await show(NO_EXPLAINS, false, true)

    expect(running.querySelector('.jq-none')?.textContent).toBe('')
  })

  it('number of requests in the header', async () => {
    const container = await show(explainsOf([[QUERY, QUERY_ANSWER]]))

    expect(texts(container, '.jq-head > *')).toEqual(['Query explain', '1 request'])
  })
})

describe('one query', () => {
  it('one row with the conditions in real values and the numbers Google reported, without a total', async () => {
    const container = await show(explainsOf([[QUERY, QUERY_ANSWER]]))

    expect(texts(container, '.qx-th > span').slice(1)).toEqual(['Query', 'Returned', 'Billed reads', 'Server time'])
    expect(items(container).map(rowOf)).toEqual([
      { kind: 'Query', path: 'orders', times: null, cond: "status == 'paid' · limit 50", nums: ['50', '50', '18 ms'] },
    ])
    expect(container.querySelector('.qx-total')).toBeNull()
    // The help button belongs to the Read units column.
    expect(container.querySelector('.qx-th .help')).toBeNull()
  })

  it('starts collapsed, and a click expands the billing breakdown, scan counts and indexes used', async () => {
    const container = await show(explainsOf([[QUERY, QUERY_ANSWER]]))
    const item = must(items(container)[0])
    const row = must(opener(item))

    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(item.querySelector('.qx-detail')).toBeNull()

    await click(row)

    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(item.classList.contains('open')).toBe(true)
    expect(tracked.tools).toEqual([['script_explain_expand', { kind: 'query', grouped: false }]])

    const detail = must(item.querySelector('.qx-detail .query-explain'))

    expect(detail.querySelector('.billing')).not.toBeNull()
    expect(detail.querySelector('.scans')).not.toBeNull()
    expect(detail.querySelector('.indexes .collection-id')?.textContent).toBe('orders')
    // The three summary cells are already in the row.
    expect(detail.querySelector('.summary')).toBeNull()
    expect(detail.querySelector('.brand')).toBeNull()

    await click(row)

    expect(item.querySelector('.qx-detail')).toBeNull()
    // Collapsing sends no event.
    expect(tracked.tools).toHaveLength(1)
  })

  it('expands with Enter and Space too', async () => {
    const container = await show(explainsOf([[QUERY, QUERY_ANSWER]]))
    const item = must(items(container)[0])
    const row = must(opener(item))

    await act(async () => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(item.querySelector('.qx-detail')).not.toBeNull()

    await act(async () => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    })

    expect(item.querySelector('.qx-detail')).toBeNull()
  })

  it('an explain with only the plan shows — for returned and time, and expands to the indexes only', async () => {
    const plan = { planSummary: metrics(0, 0, 0).planSummary }
    const container = await show(explainsOf([[QUERY, answer([{ explainMetrics: plan }])]]))
    const item = must(items(container)[0])

    expect(rowOf(item).nums).toEqual(['—', '1', '—'])

    await click(must(opener(item)))

    const detail = must(item.querySelector('.qx-detail .query-explain'))

    expect(detail.querySelector('.indexes')).not.toBeNull()
    expect(detail.querySelector('.billing')).toBeNull()
    expect(detail.querySelector('.scans')).toBeNull()
  })
})

describe('loops', () => {
  const LOOP: [Request, ReturnType<typeof answer>][] = [
    [get('/specialties'), answer({ documents: [{}, {}, {}] })],
    [count('a'), countAnswer(120)],
    [count('b'), countAnswer(1400)],
    [count('c'), countAnswer(7)],
  ]

  it('the same shape is one row with * in place of the document ID and a count, and the total is the sum of the numbers in the cells', async () => {
    const container = await show(explainsOf(LOOP))

    expect(texts(container, '.jq-count')).toEqual(['4 requests'])
    expect(items(container).map(rowOf)).toEqual([
      { kind: 'Document list', path: 'specialties', times: null, cond: null, nums: ['3', '3', '—'] },
      { kind: 'Count', path: 'specialties/*/workers', times: '×3', cond: 'count()', nums: ['3', '3', '54 ms'] },
    ])
    expect(texts(must(container.querySelector('.qx-total')), 'span')).toEqual(['', 'Total', '6', '6', ''])
  })

  it('expanding a grouped row shows one row per run with the real path, and the shared indexes below', async () => {
    const container = await show(explainsOf(LOOP))
    const item = must(items(container)[1])

    await click(must(opener(item)))

    expect(tracked.tools).toEqual([['script_explain_expand', { kind: 'count', grouped: true }]])
    expect(texts(item, '.qx-run .qx-runpath')).toEqual([
      'specialties/a/workers',
      'specialties/b/workers',
      'specialties/c/workers',
    ])
    expect(texts(item, '.qx-run .qx-scanned')).toEqual([
      '120 index entries scanned',
      '1,400 index entries scanned',
      '7 index entries scanned',
    ])
    expect(texts(must(item.querySelector('.qx-run')), '.qx-num')).toEqual(['1', '1', '18 ms'])

    const detail = must(item.querySelector('.qx-detail .query-explain'))

    expect(detail.querySelector('.indexes .collection-id')?.textContent).toBe('workers')
    // The numbers are in the run rows.
    expect(detail.querySelector('.billing')).toBeNull()
    expect(detail.querySelector('.scans')).toBeNull()
  })

  it('a document list row does not expand and has no copy button', async () => {
    const container = await show(explainsOf(LOOP))
    const item = must(items(container)[0])

    expect(opener(item)).toBeNull()
    expect(item.querySelector('.qx-chev svg')).toBeNull()
    expect(item.querySelector('.qx-copy')).toBeNull()
  })

  it('a loop where only the value differs shows * in place of the value, and the real values in the run rows', async () => {
    const one = (value: string) =>
      post(':runQuery', { structuredQuery: { from: [{ collectionId: 'orders' }], where: where(value) } })
    const container = await show(
      explainsOf([
        [one('paid'), QUERY_ANSWER],
        [one('refunded'), QUERY_ANSWER],
      ]),
    )
    const item = must(items(container)[0])

    expect(rowOf(item)).toMatchObject({ path: 'orders', times: '×2', cond: 'status == *' })

    await click(must(opener(item)))

    expect(texts(item, '.qx-run .qx-runpath')).toEqual(["status == 'paid'", "status == 'refunded'"])
  })

  it('repeating the same request shows the real value instead of *, and conditions keep their real value when only the path differs', async () => {
    const same = await show(
      explainsOf([
        [QUERY, QUERY_ANSWER],
        [QUERY, QUERY_ANSWER],
      ]),
    )

    expect(rowOf(must(items(same)[0]))).toMatchObject({
      path: 'orders',
      times: '×2',
      cond: "status == 'paid' · limit 50",
    })

    const sub = (parent: string) =>
      post(`/shops/${parent}:runQuery`, {
        structuredQuery: { from: [{ collectionId: 'orders' }], where: where('paid') },
      })
    const paths = await show(
      explainsOf([
        [sub('a'), QUERY_ANSWER],
        [sub('b'), QUERY_ANSWER],
      ]),
    )

    expect(rowOf(must(items(paths)[0]))).toMatchObject({ path: 'shops/*/orders', cond: "status == 'paid'" })
  })

  it('run rows go only as far as those held, and the rest become a "not shown" row', async () => {
    const many = Array.from({ length: MAX_EXPLAIN_RUNS + 12 }, (_, index): [Request, ReturnType<typeof answer>] => [
      count(`s${index}`),
      countAnswer(index),
    ])
    const container = await show(explainsOf(many))
    const item = must(items(container)[0])

    expect(rowOf(item).times).toBe(`×${MAX_EXPLAIN_RUNS + 12}`)

    await click(must(opener(item)))

    expect(item.querySelectorAll('.qx-run .qx-runpath')).toHaveLength(MAX_EXPLAIN_RUNS)
    expect(texts(item, '.qx-run .qx-omit')).toEqual(['12 more not shown'])
  })
})

describe('pipelines (Enterprise)', () => {
  it('the columns are named Read units and Latency, with help next to Read units', async () => {
    const container = await show(explainsOf([[PIPELINE, PIPELINE_ANSWER]]), true)

    expect(texts(container, '.qx-th > span').slice(1)).toEqual(['Query', 'Returned', 'Read units', 'Latency'])
    expect(items(container).map(rowOf)).toEqual([
      { kind: 'Pipeline', path: 'orders', times: null, cond: null, nums: ['5', '41', '14.21 ms'] },
    ])

    const help = must(container.querySelector<HTMLElement>('.qx-th .help'))
    const text = must(container.querySelector('.qx-help'))

    expect(text.hasAttribute('hidden')).toBe(true)

    await click(help)

    expect(help.getAttribute('aria-expanded')).toBe('true')
    expect(text.hasAttribute('hidden')).toBe(false)
    expect(text.textContent).not.toBe('')
  })

  it('expands to the data read, rows scanned and execution tree', async () => {
    const container = await show(explainsOf([[PIPELINE, PIPELINE_ANSWER]]), true)
    const item = must(items(container)[0])

    await click(must(opener(item)))

    const detail = must(item.querySelector('.qx-detail .query-explain'))

    expect(texts(detail, '.summary.small dt')).toEqual(['Data read', 'Rows scanned'])
    expect(texts(detail, '.summary.small dd')).toEqual(['9.21 KiB', '1,204'])
    expect(detail.querySelector('.plan table')).not.toBeNull()
  })

  it('tells the edition from the rows while it is unknown: a row with read units means the Enterprise columns', async () => {
    const container = await show(explainsOf([[PIPELINE, PIPELINE_ANSWER]]), null)

    expect(texts(container, '.qx-th > span').slice(3)).toEqual(['Read units', 'Latency'])
  })
})

describe('failed queries', () => {
  it('the row stays in place with the error text, shows — for its numbers, does not expand and has no copy button', async () => {
    const container = await show(
      explainsOf([
        [QUERY, QUERY_ANSWER],
        [post(':runQuery', { structuredQuery: { from: [{ collectionId: 'users' }] } }), MISSING_INDEX],
      ]),
    )
    const item = must(items(container)[1])

    expect(rowOf(item)).toMatchObject({ kind: 'Query', path: 'users', nums: ['—', '—', '—'] })
    expect(item.querySelector('.qx-error')?.textContent).toBe('FAILED_PRECONDITION · The query requires an index.')
    expect(opener(item)).toBeNull()
    expect(item.querySelector('.qx-copy')).toBeNull()
    // The total covers only the visible numbers, so the failed row is not counted.
    expect(texts(must(container.querySelector('.qx-total')), '.qx-num')).toEqual(['50', '50'])
  })
})

describe('classic queries on Enterprise', () => {
  it('shows only the returned count, with — for read units and latency, and does not expand', async () => {
    const container = await show(
      explainsOf([[QUERY, answer([{ document: {} }, { document: {} }, { readTime: 't' }])]]),
      true,
    )
    const item = must(items(container)[0])

    expect(texts(container, '.qx-th > span').slice(3)).toEqual(['Read units', 'Latency'])
    expect(rowOf(item).nums).toEqual(['2', '—', '—'])
    expect(opener(item)).toBeNull()
    expect(item.querySelector('.qx-copy')).toBeNull()
  })

  it('the total also shows — in that cell when no row has read units', async () => {
    const classic = answer([{ document: {} }, { document: {} }, { readTime: 't' }])
    const container = await show(
      explainsOf([
        [QUERY, classic],
        [post(':runQuery', { structuredQuery: { from: [{ collectionId: 'users' }] } }), classic],
      ]),
      true,
    )

    expect(texts(must(container.querySelector('.qx-total')), '.qx-num')).toEqual(['4', '—'])
  })

  it('the read units in the total are those of pipelines only', async () => {
    const container = await show(
      explainsOf([
        [QUERY, answer([{ document: {} }, { document: {} }, { readTime: 't' }])],
        [PIPELINE, PIPELINE_ANSWER],
      ]),
      true,
    )

    expect(texts(must(container.querySelector('.qx-total')), '.qx-num')).toEqual(['7', '41'])
  })
})

describe('documents and the row limit', () => {
  it('a document read shows the path shape for getAll and — for time', async () => {
    const container = await show(
      explainsOf([
        [
          post(':batchGet', { documents: [`${ROOT}/users/a`, `${ROOT}/users/b`] }),
          answer([{ found: {} }, { missing: 'x' }]),
        ],
        [post(':listCollectionIds', {}), answer({ collectionIds: ['a', 'b'] })],
      ]),
    )

    expect(items(container).map(rowOf)).toEqual([
      { kind: 'Document', path: 'users/*', times: null, cond: null, nums: ['1', '2', '—'] },
      { kind: 'Collection list', path: '', times: null, cond: null, nums: ['2', '1', '—'] },
    ])
  })

  it('rows of different shapes beyond the limit are gathered into one "not shown" row and still count in the total', async () => {
    const many = Array.from({ length: MAX_EXPLAIN_ROWS + 3 }, (_, index): [Request, ReturnType<typeof answer>] => [
      get(`/c${index}`),
      answer({ documents: [{}, {}] }),
    ])
    const container = await show(explainsOf(many))

    expect(items(container)).toHaveLength(MAX_EXPLAIN_ROWS)
    expect(texts(container, '.qx > .qx-row .qx-omit')).toEqual(['3 more not shown'])
    expect(texts(must(container.querySelector('.qx-total')), '.qx-num')).toEqual([
      ((MAX_EXPLAIN_ROWS + 3) * 2).toLocaleString('en-US'),
      ((MAX_EXPLAIN_ROWS + 3) * 2).toLocaleString('en-US'),
    ])
  })
})

describe('copy', () => {
  it('sits at the right end of a row with an explanation, and a click copies the original without expanding the row', async () => {
    const writeText = stubClipboard()
    const container = await show(explainsOf([[QUERY, QUERY_ANSWER]]))
    const item = must(items(container)[0])
    const button = must(item.querySelector<HTMLElement>('.qx-copy'))

    expect(button.getAttribute('aria-label')).toBe('Copy query explain')

    await click(button)
    await flushAsync()

    expect(writeText).toHaveBeenCalledWith(JSON.stringify(metrics(50, 50, 61), null, 2))
    expect(item.classList.contains('open')).toBe(false)
    expect(button.classList.contains('done')).toBe(true)
    expect(item.querySelector('.copied-toast')?.classList.contains('open')).toBe(true)
    expect(item.querySelector('.copied-toast .label')?.textContent).toBe('Copied by')
    // Only the copy event is sent, because the row did not expand.
    expect(tracked.tools).toEqual([['script_explain_copy', { kind: 'query', grouped: false }]])
  })

  it('the notice goes away after 1.8 seconds', async () => {
    stubClipboard()

    const container = await show(explainsOf([[QUERY, QUERY_ANSWER]]))
    const button = must(container.querySelector<HTMLElement>('.qx-copy'))

    vi.useFakeTimers()
    await click(button)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_700)
    })

    expect(button.classList.contains('done')).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })

    expect(button.classList.contains('done')).toBe(false)
    expect(container.querySelector('.copied-toast')?.classList.contains('open')).toBe(false)
  })

  it('alerts when the clipboard cannot be written', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    })
    // A tab where the old way (execCommand) is blocked too.
    document.execCommand = vi.fn().mockReturnValue(false)

    const alerted = vi.fn()

    vi.stubGlobal('alert', alerted)

    const container = await show(explainsOf([[QUERY, QUERY_ANSWER]]))
    const button = must(container.querySelector<HTMLElement>('.qx-copy'))

    await click(button)
    await flushAsync()

    expect(alerted).toHaveBeenCalledWith('fail to copy')
    expect(button.classList.contains('done')).toBe(false)
    expect(tracked.tools).toEqual([])

    vi.unstubAllGlobals()
  })
})

describe('explainCopyText', () => {
  const rowsOf = (exchanges: [Request, ReturnType<typeof answer>][]) => explainsOf(exchanges).rows

  it('Standard: explainMetrics as JSON indented by 2 spaces', () => {
    expect(explainCopyText(must(rowsOf([[QUERY, QUERY_ANSWER]])[0]))).toBe(JSON.stringify(metrics(50, 50, 61), null, 2))
  })

  it('pipeline: the text of explainStats as is', () => {
    expect(explainCopyText(must(rowsOf([[PIPELINE, PIPELINE_ANSWER]])[0]))).toBe(STATS)
  })

  it('grouped row: in the order sent, JSON as one array and texts joined by blank lines', () => {
    const counts = rowsOf([
      [count('a'), countAnswer(120)],
      [count('b'), countAnswer(7)],
    ])

    expect(explainCopyText(must(counts[0]))).toBe(JSON.stringify([metrics(1, 1, 120), metrics(1, 1, 7)], null, 2))

    const pipelines = rowsOf([
      [PIPELINE, PIPELINE_ANSWER],
      [PIPELINE, PIPELINE_ANSWER],
    ])

    expect(explainCopyText(must(pipelines[0]))).toBe(`${STATS}\n\n${STATS}`)
  })

  it('a row that holds no explanation gives null', () => {
    expect(explainCopyText(must(rowsOf([[get('/users'), answer({ documents: [{}] })]])[0]))).toBeNull()
  })
})
