/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  ConsoleExplainBox,
  ConsoleExplainHead,
} from '../entrypoints/app.content/firestore/explainGemini/ConsoleExplainGemini'
import type { ConsoleExplain } from '../entrypoints/app.content/firestore/explainGemini/ConsoleExplainGemini'
import {
  indexJobKey,
  readIndexJob,
  resetIndexJobsForTest,
} from '../entrypoints/app.content/firestore/explainGemini/indexJob'
import { askExplainGemini, resetExplainGeminiForTest } from '../entrypoints/app.content/firestore/explainGemini/store'
import { JsQueryExplain } from '../entrypoints/app.content/firestore/jsQuery/JsQueryExplain'
import type { JsExplainGemini } from '../entrypoints/app.content/firestore/jsQuery/JsQueryExplain'
import { countsOf } from '../entrypoints/app.content/firestore/jsQuery/counts'
import { addExplainEntry, explainEntryOf, NO_EXPLAINS } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryExplains } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import { resetJsGeminiForTest } from '../entrypoints/app.content/firestore/jsQuery/gemini'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { readPipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'
import type { PipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'
import { readQueryExplain } from '../entrypoints/app.content/firestore/queryExplain'
import type { GeminiAskPhase } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import type { GoogleAccountState } from '../entrypoints/app.content/import/useGoogleAccount'
import { GoogleApiError } from '../utils/googleApi'
import { click, mountChart, unmountCharts } from './helpers/chartDom'

// **This is a regression test** for the index row of the explanation box and the place of the box (2026-12-20). It is
// the spec of a new feature. What it protects:
//  - If the index JSON in the answer passes the check, `orders ↑ status ↓ total` and [Create index] appear below the
//    explanation, before Follow up. If it fails the check, there is no index row.
//  - Without access, [Allow access and create index] and "Allow with {console account}". Clicking it opens one window
//    with the console account: allowing creates the index right away; closing it gives "Access needs to be allowed.
//    Nothing was created." and the button stays. Without the IAM permission, the message saying so and [Open Indexes
//    tab] (the console's Indexes tab, in a new tab).
//  - While creating, a bar and "Creating index · N%" (only the text without an estimate); when finished, "✓ Index
//    created" and [▶ Run again] (the query editor presses the console's Run).
//  - A run nothing was asked about (one that was run again): if it arrived after the index was finished, the place of
//    the box shows one before/after line. If it used the new index and the read units did not grow, a green
//    `✓ Used the new index · Read units a → b · Latency a → b`; otherwise an uncolored line with [Delete index] (that
//    one index, without asking).
//  - Script: only on pipeline rows of Enterprise. When a run started after the index was finished ends, that row
//    expands by itself with the before/after line at the top.
//  - The query builder (Standard) and scripts on Standard have no index row.
//
// The console's Gemini panel and editor, the Google account, the background and the user gesture check are fakes. The
// job (indexJob.ts) and the check (indexPlan.ts) are real.
//
// **What this does not prove:** the looks (SCSS: the sizes and colors of the mockup), the real consent window and Admin
// API, and where it appears and scrolls in the real console. Check those in the dev browser.

const gemini = vi.hoisted(() => ({
  asks: [] as {
    prompt: string
    options: { onPhase: (phase: GeminiAskPhase) => void; read?: (response: HTMLElement) => string }
  }[],
}))
const editor = vi.hoisted(() => ({
  text: '',
  runs: 0,
  tab: 1 as number | null,
  tabShown: true,
  selected: [] as number[],
}))
const tracked = vi.hoisted(() => ({ tools: [] as unknown[][] }))
const api = vi.hoisted(() => ({
  calls: [] as { type: string; data: any }[],
  answer: (_type: string, _data: any): any => ({}),
}))
const google = vi.hoisted(() => ({
  state: null as unknown,
  listeners: new Set<() => void>(),
  connects: [] as (string | undefined)[],
  allow: true,
}))

vi.mock('../entrypoints/app.content/firestore/quickQuery/consoleGemini', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/quickQuery/consoleGemini')>()),
  askConsoleGemini: (prompt: string, options: (typeof gemini.asks)[number]['options']) => {
    gemini.asks.push({ prompt, options })
  },
  closeGeminiPanel: () => {},
  openGeminiPanel: () => true,
}))

vi.mock('../entrypoints/app.content/firestore/consoleEditor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/consoleEditor')>()),
  readEditorText: () => ({ ok: true, text: editor.text }),
  writeEditorText: () => 'written',
  focusEditor: () => {},
  clickEditorRun: () => {
    editor.runs += 1

    return 'clicked'
  },
  selectedEditorResultTab: () => editor.tab,
  selectEditorResultTab: (index: number) => {
    editor.selected.push(index)

    return editor.tabShown
  },
}))

vi.mock('../entrypoints/app.content/plan/projectPlan', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/plan/projectPlan')>()),
  allowInProject: () => true,
}))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackConsoleTool: (...args: unknown[]) => tracked.tools.push(args),
}))

vi.mock('../utils/googleApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/googleApi')>()),
  requestGoogleApi: async (type: string, data: any) => {
    api.calls.push({ type, data })
    return api.answer(type, data)
  },
}))

vi.mock('../entrypoints/app.content/import/useGoogleAccount', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (listener: () => void) => {
    google.listeners.add(listener)

    return () => {
      google.listeners.delete(listener)
    }
  }
  const read = () => google.state

  return { useGoogleAccount: () => useSyncExternalStore(subscribe, read, read) }
})

// A click in happy-dom is always `isTrusted: false`, while creating and deleting an index accept only user input
// (ui/userGesture.ts).
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({ isUserGesture: () => true }))

const CONSOLE_ACCOUNT = 'me@example.com'
const DATABASE = 'projects/p/databases/enterprise-db'
const OPERATION = `${DATABASE}/operations/op1`
const INDEX_ID = 'CICAgJiUpoMK'
const INDEX_NAME = `${DATABASE}/collectionGroups/orders/indexes/${INDEX_ID}`
const QUERY =
  "db.pipeline()\n  .collection('orders')\n  .where(field('status').equal('paid'))\n  .sort(field('total').descending())"
const INDEX_JSON =
  '{"indexes":[{"collectionGroup":"orders","fields":[{"fieldPath":"status","order":"ASCENDING"},{"fieldPath":"total","order":"DESCENDING"}]}]}'
const ANSWER = `<p>It scanned all of orders. With an index on status and total it reads only what it needs. ${INDEX_JSON}</p>`

function setGoogle(status: GoogleAccountState['status'], patch: Partial<GoogleAccountState> = {}): void {
  const state: GoogleAccountState = {
    connections: [],
    consoleAccount: CONSOLE_ACCOUNT,
    available: true,
    status,
    scope: 'firestore',
    account: status === 'ready' ? CONSOLE_ACCOUNT : null,
    connect: async (account) => {
      google.connects.push(account)

      if (google.allow) {
        setGoogle('ready')
        return true
      }

      setGoogle(status, { failure: 'cancelled' })
      return false
    },
    isConnecting: false,
    failure: null,
    project: null,
    ...patch,
  }

  google.state = state

  for (const listener of google.listeners) {
    listener()
  }
}

/**
 * The execution tree: only the scan line of the leaf node and the numbers vary. Cut down from the measured shape
 * (test/fixtures/execute-pipeline).
 */
function statsOf(scan: string, readUnits: number, latency: string): string {
  return [
    'Execution:',
    ' results returned: 10',
    '',
    'Billing:',
    ` read units: ${readUnits}`,
    '',
    'Tree:',
    '• Compute',
    '|  $out_1: $record_1',
    '|  is query result: true',
    '|',
    '|  Execution:',
    '|   records returned: 10',
    `|   latency: ${latency} (local <1 ms)`,
    '|',
    '└── • TableScan',
    `       ${scan}`,
    '',
    '       Execution:',
    '        records returned: 10',
    `        latency: ${latency}`,
    '',
  ].join('\n')
}

const BEFORE = statsOf('source: /orders', 5000, '1.84 s')
const WITH_INDEX = statsOf(`index: /orders (status ASC, total DESC)@[id = ${INDEX_ID}]`, 3, '24.12 ms')
const WITHOUT_INDEX = statsOf('source: /orders', 5200, '1.90 s')

function pipelineExplain(stats: string): PipelineExplain {
  const explain = readPipelineExplain(stats)

  if (explain === null) {
    throw new Error('no explain')
  }

  return explain
}

const editorShown = (stats: string, arrivedAt: number, isMongo = false): ConsoleExplain => ({
  surface: 'editor',
  explain: pipelineExplain(stats),
  isMongo,
  database: DATABASE,
  arrivedAt,
})

/** One run of the query editor arrives (the interceptor's message: pipeline.ts). */
function arrive(): void {
  saveFirestorePipelineRun(
    { firestorePipelineDatabase: DATABASE, firestorePipelineStatus: 200, firestorePipelineText: '[]' },
    {} as never,
  )
}

/** Lets things run along with the fake clock: reading the operation (5 seconds) and React's work. */
async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** Gemini finishes the answer: reads its text with the store's reader and reports `answered`. */
async function answerWith(html: string): Promise<void> {
  const current = gemini.asks.at(-1)

  if (current === undefined) {
    throw new Error('not asked')
  }

  const response = document.createElement('div')

  response.innerHTML = html

  const text = current.options.read?.(response) ?? ''

  await act(async () => {
    current.options.onPhase({ phase: 'answered', text })
  })
}

/** Query editor: the box after asking with ✦ and receiving the answer. */
async function editorBox(shown: ConsoleExplain, html = ANSWER): Promise<HTMLDivElement> {
  const head = await mountChart(
    <ConsoleExplainHead shown={shown}>
      <span />
    </ConsoleExplainHead>,
  )
  const { container } = await mountChart(<ConsoleExplainBox shown={shown} />)

  await click(head.container.querySelector('.qx-gem') as HTMLButtonElement)
  await settle()
  await answerWith(html)

  return container
}

const acts = (root: ParentNode) =>
  [...root.querySelectorAll('.qx-gx-acts > *')].map((element) => element.textContent?.replace(/\s+/g, ' ').trim())
const button = (root: ParentNode, text: string) => {
  const found = [...root.querySelectorAll('button')].find((element) => element.textContent?.includes(text))

  if (found === undefined) {
    throw new Error(`no button: ${text}`)
  }

  return found
}

let operation: any

beforeEach(() => {
  vi.useFakeTimers()
  fakeBrowser.reset()
  resetExplainGeminiForTest()
  resetJsGeminiForTest()
  resetIndexJobsForTest()
  gemini.asks = []
  editor.text = QUERY
  editor.runs = 0
  editor.tab = 1
  editor.tabShown = true
  editor.selected = []
  resetPipelineRuns()
  tracked.tools = []
  api.calls = []
  google.connects = []
  google.allow = true
  setGoogle('ready')
  operation = { name: OPERATION, metadata: { state: 'INITIALIZING' } }
  api.answer = (_type, data) => {
    switch (data.request.op) {
      case 'createIndex':
        return { account: CONSOLE_ACCOUNT, result: { name: OPERATION, metadata: { index: INDEX_NAME } } }
      case 'getOperation':
        return { account: CONSOLE_ACCOUNT, result: operation }
      default:
        return { account: CONSOLE_ACCOUNT, result: {} }
    }
  }
  ;(window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
    'https://console.firebase.google.com/u/1/project/p/firestore/databases/enterprise-db/data?view=query-editor',
  )
})

afterEach(async () => {
  await unmountCharts()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('query editor: the index row', () => {
  it('shows the chips and Create index before Follow up if the index in the answer passes the check', async () => {
    const container = await editorBox(editorShown(BEFORE, 1))

    expect(container.querySelector('.qx-gx-ix code')?.textContent).toBe('orders')
    expect([...container.querySelectorAll('.qx-gx-ix .f')].map((chip) => chip.textContent)).toEqual([
      '↑ status',
      '↓ total',
    ])
    expect(acts(container)).toEqual(['orders↑ status↓ total', 'Create index', 'Follow up'])
  })

  it('has no index row if the check fails (another collection)', async () => {
    const container = await editorBox(
      editorShown(BEFORE, 1),
      `<p>Create it on users. ${INDEX_JSON.replace('orders', 'users')}</p>`,
    )

    expect(container.querySelector('.qx-gx-ix')).toBeNull()
    expect(acts(container)).toEqual(['Follow up'])
  })

  it('creating → progress bar → Index created and Run again (presses Run of the console)', async () => {
    const container = await editorBox(editorShown(BEFORE, 1))

    await click(button(container, 'Create index'))
    await settle()

    expect(api.calls[0]).toEqual({
      type: 'firestoreIndex',
      data: {
        account: CONSOLE_ACCOUNT,
        target: { projectId: 'p', databaseId: 'enterprise-db' },
        request: {
          op: 'createIndex',
          collectionGroup: 'orders',
          index: {
            queryScope: 'COLLECTION',
            fields: [
              { fieldPath: 'status', order: 'ASCENDING' },
              { fieldPath: 'total', order: 'DESCENDING' },
            ],
            density: 'DENSE',
          },
        },
      },
    })
    expect(container.querySelector('.qx-gx-prog')?.textContent).toBe('Creating index')

    operation = { ...operation, metadata: { progressDocuments: { completedWork: '37', estimatedWork: '100' } } }
    await settle(5_000)

    expect(container.querySelector('.qx-gx-prog')?.textContent).toBe('Creating index · 37%')
    expect(container.querySelector<HTMLElement>('.qx-gx-fill')?.style.width).toBe('37%')

    operation = { done: true, response: { name: INDEX_NAME } }
    await settle(5_000)

    expect(acts(container)).toEqual(['orders↑ status↓ total', 'Index created', 'Run again', 'Follow up'])

    await click(button(container, 'Run again'))

    expect(editor.runs).toBe(1)
    expect(editor.selected).toEqual([])

    // On a run the console goes to the "Results" tab and takes the query explain tab away while running. Once that run
    // arrives and the tab is back, it returns to the tab that was open when the button was pressed. Only once.
    editor.tabShown = false
    await act(async () => {
      arrive()
    })

    expect(editor.selected).toEqual([1])

    await settle(100)
    editor.tabShown = true
    await settle(100)
    await act(async () => {
      arrive()
    })
    await settle(5_000)

    expect(editor.selected).toEqual([1, 1, 1])
  })

  it('gives up after a while if the query explain tab never comes back after running again', async () => {
    const container = await editorBox(editorShown(BEFORE, 1))

    await click(button(container, 'Create index'))
    await settle()
    operation = { done: true, response: { name: INDEX_NAME } }
    await settle(5_000)
    await click(button(container, 'Run again'))

    editor.tabShown = false
    await act(async () => {
      arrive()
    })
    await settle(10_000)
    const tries = editor.selected.length

    await settle(10_000)

    expect(tries).toBeGreaterThan(10)
    expect(editor.selected.length).toBe(tries)
  })

  it('without access, allows with the console account and creates right away', async () => {
    setGoogle('consent')

    const container = await editorBox(editorShown(BEFORE, 1))

    expect(acts(container)).toEqual([
      'orders↑ status↓ total',
      'Allow access and create index',
      `Allow with ${CONSOLE_ACCOUNT}`,
      'Follow up',
    ])

    await click(button(container, 'Allow access and create index'))
    await settle()

    expect(google.connects).toEqual([CONSOLE_ACCOUNT])
    expect(api.calls.map((call) => [call.data.request.op, call.data.account])).toEqual([
      ['createIndex', CONSOLE_ACCOUNT],
    ])
  })

  it('says nothing was created and keeps the button when the access window is closed', async () => {
    setGoogle('none')
    google.allow = false

    const container = await editorBox(editorShown(BEFORE, 1))

    await click(button(container, 'Allow access and create index'))
    await settle()

    expect(api.calls).toEqual([])
    expect(container.querySelector('.qx-gx-err')?.textContent).toBe('Access needs to be allowed. Nothing was created.')
    expect(button(container, 'Allow access and create index')).toBeTruthy()
  })

  it('without the IAM permission, shows the message saying so and Open Indexes tab (the Indexes tab of the console, same account prefix, new tab)', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)

    api.answer = () => {
      throw new GoogleApiError('PERMISSION_DENIED', 'IAM_PERMISSION_DENIED')
    }

    const container = await editorBox(editorShown(BEFORE, 1))

    await click(button(container, 'Create index'))
    await settle()

    expect(container.querySelector('.qx-gx-err')?.textContent).toBe(
      "This Google account can't create indexes in this project. Nothing was created.",
    )

    await click(button(container, 'Open Indexes tab'))

    expect(open).toHaveBeenCalledWith(
      'https://console.firebase.google.com/u/1/project/p/firestore/databases/enterprise-db/indexes',
      '_blank',
      'noopener',
    )
  })

  it('MongoDB compatibility creates it as COLLECTION_GROUP with multikey and MONGODB_COMPATIBLE_API', async () => {
    const container = await editorBox(editorShown(BEFORE.replace('source: /orders', 'source: **/orders'), 1, true))

    await click(button(container, 'Create index'))
    await settle()

    expect(api.calls[0]?.data.request.index).toEqual({
      queryScope: 'COLLECTION_GROUP',
      fields: [
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: 'total', order: 'DESCENDING' },
      ],
      density: 'DENSE',
      apiScope: 'MONGODB_COMPATIBLE_API',
      multikey: true,
    })
  })
})

describe('query editor: the place of the box', () => {
  /** Up to a finished index: Create index is pressed and the operation ends. Returns the time it ended. */
  async function built(): Promise<number> {
    const container = await editorBox(editorShown(BEFORE, 1))

    await click(button(container, 'Create index'))
    await settle()
    operation = { done: true, response: { name: INDEX_NAME } }
    await settle(5_000)
    await unmountCharts()

    return readIndexJob(indexJobKey(DATABASE, QUERY))?.builtAt ?? 0
  }

  it('a run started again while creating shows a box with only the index row', async () => {
    const container = await editorBox(editorShown(BEFORE, 1))

    await click(button(container, 'Create index'))
    await settle()
    await unmountCharts()

    const { container: place } = await mountChart(<ConsoleExplainBox shown={editorShown(BEFORE, Date.now())} />)

    expect(place.querySelector('.qx-gx-body > p')).toBeNull()
    expect(acts(place)).toEqual(['orders↑ status↓ total', 'Creating index'])
  })

  it('a run that arrives after the index is finished and used it shows one green line: read units and latency before and after', async () => {
    const builtAt = await built()
    const { container } = await mountChart(<ConsoleExplainBox shown={editorShown(WITH_INDEX, builtAt + 1)} />)

    expect(container.querySelector('.qx-gx.ok')?.textContent).toBe(
      'Used the new indexRead units 5,000 → 3Latency 1.84 s → 24.12 ms',
    )
    expect(container.querySelector('.qx-gx.ok button')).toBeNull()
    expect(tracked.tools.at(-1)).toEqual([
      'explain_gemini_index',
      {
        surface: 'editor',
        edition: 'enterprise',
        stage: 'compared',
        used: true,
        read_units_before: 5000,
        read_units_after: 3,
      },
    ])
  })

  it('shows one uncolored line and Delete index if the new index was not used, and deletes only that index', async () => {
    const builtAt = await built()
    const { container } = await mountChart(<ConsoleExplainBox shown={editorShown(WITHOUT_INDEX, builtAt + 1)} />)

    expect(container.querySelector('.qx-gx.ok')).toBeNull()
    expect(container.querySelector('.qx-gx.off > b')?.textContent).toBe('Did not use the new index')

    await click(button(container, 'Delete index'))
    await settle()

    expect(api.calls.at(-1)?.data.request).toEqual({ op: 'deleteIndex', index: INDEX_NAME })
    expect(container.querySelector('.qx-gx.off .qx-gx-prog')?.textContent).toBe('Index deleted')
  })

  it('shows only Index created and Run again for a run that arrived before the index was finished', async () => {
    const builtAt = await built()
    const { container } = await mountChart(<ConsoleExplainBox shown={editorShown(BEFORE, builtAt - 1)} />)

    expect(acts(container)).toEqual(['orders↑ status↓ total', 'Index created', 'Run again'])
  })

  it('shows nothing if the text of the editor is another query', async () => {
    const builtAt = await built()

    editor.text = "db.pipeline().collection('users')"

    const { container } = await mountChart(<ConsoleExplainBox shown={editorShown(WITH_INDEX, builtAt + 1)} />)

    expect(container.innerHTML).toBe('')
  })

  it('the query builder has neither the index row nor its place', async () => {
    const explain = readQueryExplain([
      { document: {} },
      {
        explainMetrics: {
          planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(status ASC, __name__ ASC)' }] },
          executionStats: { resultsReturned: '1', executionDuration: '0.018s', readOperations: '1' },
        },
      },
    ])

    if (explain === null) {
      throw new Error('no explain')
    }

    const container = await editorBox({ surface: 'builder', explain })

    expect(container.querySelector('.qx-gx-ix')).toBeNull()
    expect(acts(container)).toEqual(['Follow up'])
  })
})

describe('script: the index row', () => {
  const BASE = 'https://firestore.googleapis.com/v1/projects/p/databases/enterprise-db/documents'
  const TARGET = { projectId: 'p', databaseId: 'enterprise-db' }
  const CODE =
    "return await db.pipeline().collection('orders').where(field('status').equal('paid')).sort(field('total').descending()).execute()"
  const request = {
    url: `${BASE}:executePipeline?$alt=json%3Benum-encoding=int`,
    method: 'POST',
    headers: {},
    body: JSON.stringify({
      structuredPipeline: { pipeline: { stages: [{ name: 'collection', args: [{ referenceValue: '/orders' }] }] } },
    }),
  }

  function explainsOf(stats: string): JsQueryExplains {
    const response = {
      status: 200,
      headers: {},
      body: JSON.stringify([{ results: [{}], executionTime: 't', explainStats: { data: { value: stats } } }]),
    }
    const entry = explainEntryOf(1, request, response, countsOf(request, response))

    return entry === null ? NO_EXPLAINS : addExplainEntry(NO_EXPLAINS, entry)
  }

  async function show(stats: string, startedAt: number, { isEnterprise = true, run = 'run-1' } = {}) {
    const reruns: number[] = []
    const geminiOf = (): JsExplainGemini => ({
      scope: `p/enterprise-db:${run}`,
      code: CODE,
      change: null,
      onAsk: (row, key) => {
        askExplainGemini({ key, surface: 'script', edition: 'enterprise', prompt: async () => `question ${row.key}` })
      },
      onFix: () => null,
      index: isEnterprise ? { target: TARGET, startedAt, onRerun: () => reruns.push(1) } : null,
    })
    const mounted = await mountChart(
      <JsQueryExplain explains={explainsOf(stats)} isEnterprise={isEnterprise} isRunning={false} gemini={geminiOf()} />,
    )

    return { container: mounted.container, reruns }
  }

  async function askRow(container: HTMLElement): Promise<void> {
    await click(container.querySelector('.qx-gem') as HTMLButtonElement)
    await settle()
    await answerWith(ANSWER)
  }

  it('pipeline row on Enterprise: creates the index from the answer, and Run again runs the script again', async () => {
    const { container, reruns } = await show(BEFORE, 1)

    await askRow(container)

    expect(acts(container)).toEqual(['orders↑ status↓ total', 'Create index', 'Follow up'])

    await click(button(container, 'Create index'))
    await settle()
    operation = { done: true, response: { name: INDEX_NAME } }
    await settle(5_000)

    expect(tracked.tools.filter(([name]) => name === 'explain_gemini_index').map(([, detail]) => detail)).toEqual([
      { surface: 'script', edition: 'enterprise', stage: 'created' },
      { surface: 'script', edition: 'enterprise', stage: 'built' },
    ])

    await click(button(container, 'Run again'))

    expect(reruns).toEqual([1])
  })

  it('when a run started after the index was finished ends, the row expands by itself with the before/after line at the top (read units and the time column of the row)', async () => {
    const first = await show(BEFORE, 1)

    await askRow(first.container)
    await click(button(first.container, 'Create index'))
    await settle()
    operation = { done: true, response: { name: INDEX_NAME } }
    await settle(5_000)
    await unmountCharts()

    // Fake clock: the time the index was finished is now or earlier.
    const { container } = await show(WITH_INDEX, Date.now() + 1, { run: 'run-2' })
    const item = container.querySelector('.qx-item')

    expect(item?.classList.contains('open')).toBe(true)
    expect(item?.querySelector('.qx-gx.ok')?.textContent).toBe(
      'Used the new indexRead units 5,000 → 3Latency 1,840 ms → 24.12 ms',
    )
  })

  it('Standard (no place for an index) has no index row', async () => {
    const { container } = await show(BEFORE, 1, { isEnterprise: false })

    await askRow(container)

    expect(container.querySelector('.qx-gx-ix')).toBeNull()
    expect(acts(container)).toEqual(['Follow up'])
  })
})
