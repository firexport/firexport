/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  builderQueryLines,
  ConsoleExplainBox,
  ConsoleExplainHead,
  consoleExplainKey,
  consoleExplainQuestion,
} from '../entrypoints/app.content/firestore/explainGemini/ConsoleExplainGemini'
import type { ConsoleExplain } from '../entrypoints/app.content/firestore/explainGemini/ConsoleExplainGemini'
import { readExplainAsk, resetExplainGeminiForTest } from '../entrypoints/app.content/firestore/explainGemini/store'
import { readPipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'
import type { PipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'
import { readQueryExplain } from '../entrypoints/app.content/firestore/queryExplain'
import type { QueryExplain } from '../entrypoints/app.content/firestore/queryExplain'
import type { GeminiAskPhase } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import { MESSAGES } from '../utils/i18n/messages'
import { click, mountChart, unmountCharts } from './helpers/chartDom'
import { flushAsync } from './helpers/firestoreApp'

// **This is a regression test** for the ✦ and the plain explanation box in the query explain tab of the query builder
// and the query editor (2026-12-19, firestore/explainGemini/ConsoleExplainGemini.tsx). It is the spec of a new feature.
// What it protects:
//  - The question of the query builder: the last run query from the URL (scope, conditions, sort, limit; English lines)
//    and the raw `explainMetrics` of that run. It asks for neither a fixed query nor an index.
//  - The question of the query editor: the text of the editor and the explain text of that run. The fixed query is one
//    code block and the index one line of JSON.
//  - ✦: does not ask in a blocked project of the Free plan (the pricing dialog is projectPlan.ts). The ✦ of an answered
//    box does not ask again.
//  - "Fix it this way" in the box is only in the query editor: it pastes into the console's editor (without running)
//    and becomes "✓ Fixed". It is absent if the query in the answer is the same as the current text of the editor. If
//    inserting fails, it stays as it is.
//  - The key of a box belongs to each run (explain object): a new run is a new box.
//
// The console's Gemini panel and editor are fakes (handling the panel is in test/explainGemini.test.ts, where things
// are attached is in test/checkAndRenderQueryExplain.gate.test.ts).
//
// **What this does not prove:** where the ✦ and the box appear in the real console and how they look, and pasting into
// the real editor. Check those in the dev browser.

const gemini = vi.hoisted(() => ({
  asks: [] as {
    prompt: string
    options: { onPhase: (phase: GeminiAskPhase) => void; read?: (response: HTMLElement) => string }
  }[],
}))
const editor = vi.hoisted(() => ({
  text: '',
  written: [] as string[],
  write: 'written' as 'written' | 'unverified' | 'failed',
  focused: 0,
}))
const plan = vi.hoisted(() => ({ allowed: true, asked: [] as string[] }))
const tracked = vi.hoisted(() => ({ tools: [] as unknown[][] }))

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
  writeEditorText: (text: string) => {
    editor.written.push(text)

    return editor.write
  },
  focusEditor: () => {
    editor.focused += 1
  },
}))

vi.mock('../entrypoints/app.content/plan/projectPlan', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/plan/projectPlan')>()),
  allowInProject: (feature: string) => {
    plan.asked.push(feature)

    return plan.allowed
  },
}))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackConsoleTool: (...args: unknown[]) => tracked.tools.push(args),
}))

const KO = MESSAGES.ko.explainGemini.prompt
const EN = MESSAGES.en.explainGemini.prompt

const METRICS = {
  planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(status ASC, __name__ ASC)' }] },
  executionStats: {
    resultsReturned: '50',
    executionDuration: '0.018s',
    readOperations: '50',
    debugStats: { index_entries_scanned: '61', documents_scanned: '50' },
  },
}

function queryExplain(): QueryExplain {
  const explain = readQueryExplain([{ document: {} }, { explainMetrics: METRICS }])

  if (explain === null) {
    throw new Error('no explain')
  }

  return explain
}

const STATS =
  'Execution:\n results returned: 5\n\nBilling:\n read units: 41\n\nTree:\n• Compute\n|  Execution:\n|   records returned: 5\n'

/**
 * The database of the query editor run and the time it arrived: used for the key of the index row and for the
 * before/after comparison.
 */
const EDITOR_RUN = { database: 'projects/p/databases/(default)', arrivedAt: 1 }

function pipelineExplain(): PipelineExplain {
  const explain = readPipelineExplain(STATS)

  if (explain === null) {
    throw new Error('no explain')
  }

  return explain
}

/**
 * The query builder query as the console writes it to the URL on a run: `status == 'paid'`, `total` descending, limit
 * 50 (the syntax in utils/consoleQuery.ts).
 */
const BUILDER_URL = new URL(
  'https://console.firebase.google.com/project/p/firestore/databases/-default-/data/query?view=query-view&scopeType=collection&scopeName=%2Forders&query=3%7CWH%7C1%7C6%2Fstatus%7CEQ%7CSTR%7C4%2Fpaid%7CORD%7C5%2Ftotal%7CDESC%7CLIM%7C2%2F50',
)

beforeEach(() => {
  fakeBrowser.reset()
  resetExplainGeminiForTest()
  gemini.asks = []
  editor.text = ''
  editor.written = []
  editor.write = 'written'
  editor.focused = 0
  plan.allowed = true
  plan.asked = []
  tracked.tools = []
})

afterEach(async () => {
  await unmountCharts()
})

describe('the question', () => {
  it('query builder: scope, conditions, sort, limit and the raw explainMetrics of the run, asking for neither a fixed query nor an index', () => {
    expect(builderQueryLines(BUILDER_URL)).toEqual([
      'collection: /orders',
      'filter: status == "paid"',
      'sort: total descending',
      'limit: 50',
    ])

    const question = consoleExplainQuestion({ surface: 'builder', explain: queryExplain() }, MESSAGES.en, BUILDER_URL)
    const lines = question.split('\n')

    expect(lines.slice(0, 4)).toEqual([
      `${EN.heads.builder} ${EN.easy}`,
      `• ${EN.first}`,
      `• ${EN.reduce}`,
      `• ${EN.enough}`,
    ])
    expect(question).not.toContain(EN.indexShape)
    expect(lines.slice(lines.indexOf('Query:'), lines.indexOf('Query:') + 5)).toEqual([
      'Query:',
      'collection: /orders',
      'filter: status == "paid"',
      'sort: total descending',
      'limit: 50',
    ])
    expect(lines.slice(lines.indexOf("Google's query explanation: {"))).toEqual([
      "Google's query explanation: {",
      ...JSON.stringify(METRICS, null, 2).split('\n').slice(1),
    ])
  })

  it('collection group with an unreadable query: only the scope', () => {
    const url = new URL(BUILDER_URL)

    url.searchParams.set('scopeType', 'collection_group')
    url.searchParams.set('scopeName', 'items')
    url.searchParams.set('query', 'x')

    expect(builderQueryLines(url)).toEqual(['collection group: items'])
  })

  it('query editor: the text of the editor and the explain text of the run, with the fixed query and index JSON lines', () => {
    editor.text = "db.pipeline()\n\n  .collection('orders')\n  .limit(5)"

    const lines = consoleExplainQuestion(
      { surface: 'editor', explain: pipelineExplain(), isMongo: false, ...EDITOR_RUN },
      MESSAGES.ko,
      BUILDER_URL,
    ).split('\n')

    expect(lines.slice(0, 5)).toEqual([
      '아래 쿼리 편집기 쿼리의 쿼리 설명입니다. 쿼리 설명을 처음 보는 사람도 알도록 정말 쉽게 설명해 주세요.',
      `• ${KO.first}`,
      `• ${KO.reduce} ${KO.fixes.editor}`,
      `• ${KO.enough}`,
      `• ${KO.index} ${KO.indexShape}`,
    ])
    expect(lines.slice(5)).toEqual([
      '',
      '쿼리:',
      'db.pipeline()',
      "  .collection('orders')",
      '  .limit(5)',
      '',
      'Google의 쿼리 설명: Execution:',
      ' results returned: 5',
      'Billing:',
      ' read units: 41',
      'Tree:',
      '• Compute',
      '|  Execution:',
      '|   records returned: 5',
    ])
  })

  it('the key of the box belongs to each run (explain object)', () => {
    const explain = queryExplain()

    expect(consoleExplainKey({ surface: 'builder', explain })).toBe(consoleExplainKey({ surface: 'builder', explain }))
    expect(consoleExplainKey({ surface: 'builder', explain })).not.toBe(
      consoleExplainKey({ surface: 'builder', explain: queryExplain() }),
    )
  })
})

async function showHead(shown: ConsoleExplain) {
  const { container } = await mountChart(
    <ConsoleExplainHead shown={shown}>
      <div className="explain-view" />
    </ConsoleExplainHead>,
  )

  return container
}

/** Gemini finishes the answer: reads its text with the store's reader and reports `answered`. */
async function answerWith(html: string) {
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

const codeBlock = (code: string) =>
  `<fire-code-block><div class="fire-code-block">${code.replace(/</g, '&lt;')}</div></fire-code-block>`
const FIXED = "db.pipeline()\n  .collection('orders')\n  .where(field('status').equal('paid'))\n  .limit(5)"

describe('✦', () => {
  it('asks when clicked and sends the surface and edition to analytics', async () => {
    const shown: ConsoleExplain = { surface: 'editor', explain: pipelineExplain(), isMongo: true, ...EDITOR_RUN }
    const container = await showHead(shown)
    const button = container.querySelector<HTMLButtonElement>('.explain-head > .qx-gem.cx-gem')

    expect(button?.nextElementSibling?.className).toBe('explain-view')

    await click(button as HTMLButtonElement)
    await flushAsync()

    expect(plan.asked).toEqual(['explain_gemini'])
    expect(gemini.asks).toHaveLength(1)
    expect(readExplainAsk(consoleExplainKey(shown))).toEqual({ status: 'asking', wait: 'gemini' })

    await answerWith('<p>It read everything.</p>')

    expect(tracked.tools).toEqual([
      ['explain_gemini', expect.objectContaining({ surface: 'editor', edition: 'mongo', outcome: 'answered' })],
    ])
  })

  it('does not ask in a blocked project', async () => {
    plan.allowed = false

    const container = await showHead({ surface: 'builder', explain: queryExplain() })

    await click(container.querySelector('.qx-gem') as HTMLButtonElement)
    await flushAsync()

    expect(gemini.asks).toEqual([])
  })

  it('the ✦ of an answered box does not ask again', async () => {
    const container = await showHead({ surface: 'builder', explain: queryExplain() })
    const button = container.querySelector('.qx-gem') as HTMLButtonElement

    await click(button)
    await flushAsync()
    await answerWith('<p>It read everything.</p>')
    await click(button)
    await flushAsync()

    expect(gemini.asks).toHaveLength(1)
  })
})

async function askAndShowBox(shown: ConsoleExplain, html: string) {
  const head = await showHead(shown)
  const { container } = await mountChart(<ConsoleExplainBox shown={shown} />)

  expect(container.querySelector('.cx-gemini')).toBeNull()

  await click(head.querySelector('.qx-gem') as HTMLButtonElement)
  await flushAsync()
  expect(container.querySelector('.cx-gemini .qx-gx.wait')).not.toBeNull()

  await answerWith(html)

  return container
}

const buttons = (root: ParentNode) => [...root.querySelectorAll('.qx-gx-acts button')].map((b) => b.textContent)

describe('the plain explanation box', () => {
  it('query editor: Fix it this way pastes into the console editor and becomes ✓ Fixed', async () => {
    editor.text = "db.pipeline()\n  .collection('orders')\n  .limit(5)"

    const container = await askAndShowBox(
      { surface: 'editor', explain: pipelineExplain(), isMongo: false, ...EDITOR_RUN },
      `<p>It scanned all of orders.</p>${codeBlock(FIXED)}`,
    )

    expect(container.querySelector('.qx-gx-body > p')?.textContent).toBe('It scanned all of orders.')
    expect(buttons(container)).toEqual(['Fix it this way', 'Follow up'])

    await click(container.querySelector('.qx-gx-fix') as HTMLButtonElement)

    expect(editor.written).toEqual([FIXED])
    expect(editor.focused).toBe(1)
    expect(buttons(container)).toEqual(['Fixed', 'Follow up'])
    expect(tracked.tools.filter(([name]) => name === 'explain_gemini_fix')).toEqual([
      ['explain_gemini_fix', { surface: 'editor' }],
    ])
  })

  it('stays Fix it this way if inserting fails', async () => {
    editor.write = 'failed'

    const container = await askAndShowBox(
      { surface: 'editor', explain: pipelineExplain(), isMongo: false, ...EDITOR_RUN },
      `<p>Change it.</p>${codeBlock(FIXED)}`,
    )

    await click(container.querySelector('.qx-gx-fix') as HTMLButtonElement)

    expect(buttons(container)).toEqual(['Fix it this way', 'Follow up'])
    expect(tracked.tools.filter(([name]) => name === 'explain_gemini_fix')).toEqual([])
  })

  it('shows only Follow up if the query in the answer equals the current text of the editor', async () => {
    editor.text = `${FIXED}\n`

    const container = await askAndShowBox(
      { surface: 'editor', explain: pipelineExplain(), isMongo: false, ...EDITOR_RUN },
      `<p>It already reads only what it needs.</p>${codeBlock(FIXED)}`,
    )

    expect(buttons(container)).toEqual(['Follow up'])
  })

  it('the query builder has no Fix it this way', async () => {
    const container = await askAndShowBox(
      { surface: 'builder', explain: queryExplain() },
      `<p>Change it.</p>${codeBlock("where('status', '==', 'paid')")}`,
    )

    expect(buttons(container)).toEqual(['Follow up'])
  })
})
