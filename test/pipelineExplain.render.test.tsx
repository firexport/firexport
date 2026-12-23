/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PipelineExplainCard } from '../entrypoints/app.content/firestore/PipelineExplainCard'
import { readPipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'
import type { PipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'
import { resetLocale, setLocale } from '../utils/i18n/current'

// **This is a regression test.** It covers the summary card at the top of the "Query explain" tab of the Enterprise
// query editor (2026-10-22, firestore/PipelineExplainCard.tsx; §11 of the design). Where and when it is attached is
// covered by checkAndRenderQueryExplain.gate.test.ts, and the rules for reading the text by pipelineExplain.test.ts.
// This file is about what is drawn.
//  - Summary: Returned · Read units · Latency (the root) · Data read · Rows scanned. Items that could not be read are
//    absent.
//  - Execution tree: top to bottom, indented by depth. The tooltip of a node holds our own description and the original
//    lines of that node; then come the attributes in brief, the rows returned (+ rows scanned) and own time, and two
//    bars (rows returned scaled to the maximum in the tree, own time to the latency of the root). It makes no judgment.
//  - Two help items (Read units · Execution tree): pressing one shows a line below.
//  - The card sends no analytics: `ui_view` (`query_explain`) is sent by the view button
//    (explainViewSelect.render.test.tsx, 2026-10-23).
//
// **What this does not prove:** how it looks inside the console. That can only be seen in the real one.

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
}))

function explainOf(name: string): PipelineExplain {
  const chunks = JSON.parse(
    readFileSync(join(process.cwd(), 'test/fixtures/execute-pipeline', `${name}.response.json`), 'utf8'),
  ) as { explainStats?: { data?: { value?: string } } }[]
  const explain = readPipelineExplain(chunks.at(-1)?.explainStats?.data?.value)

  if (explain === null) {
    throw new Error(`no explain in ${name}`)
  }

  return explain
}

let root: Root
let container: HTMLDivElement

async function render(explain: PipelineExplain) {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  await act(async () => {
    root.render(<PipelineExplainCard explain={explain} />)
  })
}

function summary() {
  return [...container.querySelectorAll('.summary > div')].map((row) => [
    row.querySelector('dt')?.textContent,
    row.querySelector('dd')?.textContent,
  ])
}

/** For each row of the tree: [text of the node cell, rows returned cell, own time cell, indent]. */
function planRows() {
  return [...container.querySelectorAll<HTMLElement>('tr.plan-node')].map((row) => {
    const [node, records, time] = [...row.querySelectorAll<HTMLElement>('td')]

    return [node?.textContent, records?.textContent, time?.textContent, node?.style.paddingLeft]
  })
}

function fills(column: 'records' | 'time') {
  return [...container.querySelectorAll<HTMLElement>(`tr.plan-node td.${column} .fill`)].map((fill) => fill.style.width)
}

beforeEach(() => {
  mocks.trackUiView.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  resetLocale()
})

describe('each measured run', () => {
  it('Native aggregation: five summary items and three nodes', async () => {
    await render(explainOf('native-aggregate'))

    expect(container.querySelector('.brand')?.textContent).toBe('FirexportQuery explain summary')
    expect(summary()).toEqual([
      ['Returned', '2'],
      ['Read units', '1'],
      ['Latency', '9.44 ms'],
      ['Data read', '732 B'],
      ['Rows scanned', '6'],
    ])
    expect([...container.querySelectorAll('.plan-table th')].map((cell) => cell.textContent)).toEqual([
      'Node',
      'Rows returned',
      'Own time',
    ])
    expect(planRows()).toEqual([
      ['Compute', '2', '<1 ms', '0px'],
      ['HashAggregate', '2', '<1 ms', '16px'],
      ['TableScan/fx_basic', '6 · 6 scanned', '9.14 ms', '32px'],
    ])
  })

  it('bars: rows returned are scaled to the maximum in the tree (6), own time to the latency of the root (9.44ms)', async () => {
    await render(explainOf('native-aggregate'))

    expect(fills('records').map((width) => Math.round(Number.parseFloat(width)))).toEqual([33, 33, 100])
    // `<1 ms` counts as 0.5ms.
    expect(fills('time').map((width) => Math.round(Number.parseFloat(width)))).toEqual([5, 5, 97])
  })

  it('the tooltip of a node name is our own description and the original lines of that node', async () => {
    await render(explainOf('native-aggregate'))

    const title = container.querySelectorAll('.node-name')[2]?.getAttribute('title') ?? ''

    expect(title.split('\n')[0]).toBe(
      'Scans the whole collection without an index. Its cost grows with the size of the collection.',
    )
    expect(title).toContain('source: /fx_basic')
    expect(title).toContain('records scanned: 6')
  })

  it('MongoDB compatibility: the same card', async () => {
    await render(explainOf('mongo-fx-bson'))

    expect(planRows().map((row) => row[0])).toEqual(['Compute', 'TableScan**/fx_bson'])
  })
})

describe('items that could not be read', () => {
  it('without a tree only the summary is shown, and a missing summary item leaves out only that item', async () => {
    await render(readPipelineExplain('Billing:\n read units: 4\n') as PipelineExplain)

    expect(summary()).toEqual([['Read units', '4']])
    expect(container.querySelector('.plan')).toBeNull()
  })

  it('the tooltip of an unknown node has only the original lines, without a description', async () => {
    await render(readPipelineExplain('Tree:\n• NewNode\n|  something: 1\n|  records returned: 3\n') as PipelineExplain)

    expect(container.querySelector('.node-name')?.getAttribute('title')).toBe('something: 1\nrecords returned: 3')
    expect(planRows()).toEqual([['NewNode', '3', '', '0px']])
  })
})

describe('help', () => {
  it('read units and execution tree: pressing shows a line below, pressing again folds it', async () => {
    await render(explainOf('native-aggregate'))

    const helpText = container.querySelector<HTMLElement>('.help-text')
    const [readUnits, tree] = [...container.querySelectorAll<HTMLButtonElement>('button.help')]

    expect([readUnits, tree].map((button) => button?.getAttribute('aria-label'))).toEqual([
      'Learn more about Read units',
      'Learn more about Execution tree',
    ])
    expect(helpText?.hidden).toBe(true)

    await act(async () => {
      readUnits?.click()
    })
    expect(helpText?.textContent).toContain('4 KiB')

    await act(async () => {
      tree?.click()
    })
    expect(helpText?.textContent).toContain('Own time')

    await act(async () => {
      tree?.click()
    })
    expect(helpText?.hidden).toBe(true)
  })
})

describe('language and analytics', () => {
  it('is in Korean when the console is in Korean, with node names and attributes unchanged', async () => {
    setLocale('ko')

    await render(explainOf('native-aggregate'))

    expect(summary().map((row) => row[0])).toEqual(['반환', '읽기 단위', '지연 시간', '읽은 데이터', '훑은 행'])
    expect(planRows()[2]).toEqual(['TableScan/fx_basic', '6 · 6행 훑음', '9.14 ms', '32px'])
  })

  it('the card sends no analytics: the view button does', async () => {
    await render(explainOf('native-aggregate'))
    await render(explainOf('native-aggregate'))

    expect(mocks.trackUiView).not.toHaveBeenCalled()
  })
})
