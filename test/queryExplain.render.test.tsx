/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { QueryExplainCard } from '../entrypoints/app.content/firestore/QueryExplainCard'
import { readQueryExplain } from '../entrypoints/app.content/firestore/queryExplain'
import type { QueryExplain } from '../entrypoints/app.content/firestore/queryExplain'
import { resetLocale, setLocale } from '../utils/i18n/current'

// **This is a regression test.** It covers the summary card at the top of the "Query explain" tab (2026-10-22,
// firestore/QueryExplainCard.tsx; stage 1 of docs/query-explain-visualization.md). Where and when it is attached is
// covered by checkAndRenderQueryExplain.gate.test.ts, and the rules for reading the response by queryExplain.test.ts.
// This file is about what is drawn.
//  - The summary line (Returned, Billed reads, Server time) is always there. Lines that come from fields that may
//    change (billing details, scan counts, indexes used) are absent if they could not be read.
//  - The billing formula is written with an equals sign only when it adds up, and terms that are 0 are left out. If it
//    does not add up, only the field names and values are shown.
//  - It makes no judgment: a query that used two indexes together also just gets the one line "used together", without
//    a warning.
//  - The indexes used look like the table in the console's "Indexes" tab: Collection ID · Fields indexed (direction
//    arrows, `__name__` → Document ID) · Query scope · Type (Automatic/Composite). The original text is kept as
//    `title`, and pressing the help in the header opens a line below the table.
//  - The card sends no analytics: `ui_view` (`query_explain`) is sent by the view button
//    (explainViewSelect.render.test.tsx, 2026-10-23).
//
// **What this does not prove:** how it looks inside the console (theme variables, bar widths, narrow windows). That can
// only be seen in the real one.

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
}))

const EXPLAIN = JSON.parse(readFileSync(join(process.cwd(), 'test/fixtures/run-query/explain.json'), 'utf8')) as {
  runs: { [name: string]: { explainMetrics: unknown } }
}

function explainOf(name: string): QueryExplain {
  const explain = readQueryExplain([EXPLAIN.runs[name]])

  if (explain === null) {
    throw new Error(`no explain for ${name}`)
  }

  return explain
}

let root: Root
let container: HTMLDivElement

async function render(explain: QueryExplain, collectionId: string | null = null) {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  await act(async () => {
    root.render(<QueryExplainCard explain={explain} collectionId={collectionId} />)
  })
}

/** The cell texts of each row of the index table. */
function indexRows() {
  return [...container.querySelectorAll('tr.index')].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent),
  )
}

function headers() {
  return [...container.querySelectorAll('.index-table th')].map((cell) => cell.textContent)
}

/** For each chip: [text, name of the arrow, tooltip]. */
function chips() {
  return [...container.querySelectorAll('.field')].map((chip) => [
    chip.textContent,
    chip.querySelector('.direction')?.getAttribute('aria-label') ?? null,
    chip.getAttribute('title'),
  ])
}

function text(selector: string) {
  return container.querySelector(selector)?.textContent ?? null
}

function summary() {
  return [...container.querySelectorAll('.summary > div')].map((row) => [
    row.querySelector('dt')?.textContent,
    row.querySelector('dd')?.textContent,
  ])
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
  it('bigcoll: the summary line, reads = documents, three bars, one index', async () => {
    await render(explainOf('bigcoll'))

    expect(text('.brand')).toBe('FirexportQuery explain summary')
    expect(summary()).toEqual([
      ['Returned', '67'],
      ['Billed reads', '67'],
      ['Server time', '7 ms'],
    ])
    expect(text('.billing')).toBe('67 reads = 67 documents')
    expect([...container.querySelectorAll('.scan')].map((row) => row.textContent)).toEqual([
      'Index entries scanned67',
      'Documents scanned67',
      'Returned67',
    ])
    expect(text('.ratio')).toBe('1.0 index entries scanned per result')
    expect(container.querySelector('.together')).toBeNull()
  })

  it('two indexes: both are shown with just the one line "used together" and no warning', async () => {
    await render(explainOf('merge'))

    expect(indexRows()).toEqual([
      ['—', 'bucketDocument ID', 'Collection', 'Automatic'],
      ['—', 'nDocument ID', 'Collection', 'Automatic'],
    ])
    expect(text('.together')).toBe('2 indexes were used together')
    expect(text('.ratio')).toBe('3.0 index entries scanned per result')
    expect(container.querySelector('.query-explain')?.className).toBe('query-explain')
  })

  it('0 results: 0 returned, reads = minimum charge 1, and no ratio per result', async () => {
    await render(explainOf('empty'))

    expect(summary()[0]).toEqual(['Returned', '0'])
    expect(text('.billing')).toBe('1 read = minimum charge 1')
    expect(container.querySelector('.ratio')).toBeNull()
  })

  it('COUNT: reads = 1,000 index entries (1 per 1,000)', async () => {
    await render(explainOf('count'))

    expect(text('.billing')).toBe('1 read = 1,000 index entries (1 read, 1 per 1,000)')
  })
})

describe('when fields that may change are missing or different', () => {
  it('only the summary line remains without debugStats and indexesUsed', async () => {
    const explain = readQueryExplain([
      {
        explainMetrics: { executionStats: { readOperations: '3', resultsReturned: '3', executionDuration: '0.0004s' } },
      },
    ])

    await render(explain as QueryExplain)

    expect(summary()).toEqual([
      ['Returned', '3'],
      ['Billed reads', '3'],
      ['Server time', '0.4 ms'],
    ])
    expect(container.querySelector('.billing')).toBeNull()
    expect(container.querySelector('.scans')).toBeNull()
    expect(container.querySelector('.indexes')).toBeNull()
  })

  it('only field names and values, without an equals sign, when the billing formula does not add up', async () => {
    const explain = readQueryExplain([
      {
        explainMetrics: {
          executionStats: {
            readOperations: '7',
            executionDuration: '0.1s',
            debugStats: {
              billing_details: {
                documents_billable: '5',
                index_entries_billable: '0',
                min_query_cost: '0',
                small_ops: '0',
                knn_vector_index_entries_billable: '150',
              },
            },
          },
        },
      },
    ])

    await render(explain as QueryExplain)

    expect(text('.billing')).toBe(
      'Billing details documents_billable 5 · index_entries_billable 0 · min_query_cost 0 · small_ops 0 · knn_vector_index_entries_billable 150',
    )
  })

  it('an index that cannot be split into fields is shown verbatim, an unknown scope is verbatim too, and the type is unknown', async () => {
    const explain = readQueryExplain([
      {
        explainMetrics: {
          planSummary: { indexesUsed: [{ properties: 'vector(embedding)', query_scope: 'Something New' }] },
          executionStats: { readOperations: '1', executionDuration: '0.1s' },
        },
      },
    ])

    await render(explain as QueryExplain)

    expect(indexRows()).toEqual([['—', 'vector(embedding)', 'Something New', '—']])
  })
})

describe('indexes used: the columns of the console Indexes tab', () => {
  // 2026-10-22: `__name__ ASC` alone is hard to understand, so this follows the format and explanations of the
  // console's "Indexes" tab. Index IDs are not shown (the same day).
  function indexesExplain(properties: string | string[], scope = 'Collection') {
    const list = Array.isArray(properties) ? properties : [properties]

    return readQueryExplain([
      {
        explainMetrics: {
          planSummary: { indexesUsed: list.map((value) => ({ properties: value, query_scope: scope })) },
          executionStats: { readOperations: '1', executionDuration: '0.1s' },
        },
      },
    ]) as QueryExplain
  }

  it('the headers are Collection ID · Fields indexed · Query scope · Type', async () => {
    await render(explainOf('bigcoll'), 'bigcoll')

    expect(headers()).toEqual(['Collection ID', 'Fields indexed', 'Query scope', 'Type'])
    expect(indexRows()).toEqual([['bigcoll', 'Document ID', 'Collection', 'Automatic']])
  })

  it('composite index: a direction arrow and the path for each field, with the direction word and the original text in the tooltip', async () => {
    await render(indexesExplain('(status ASC, total DESC, __name__ DESC)'), 'fx_basic')

    expect(indexRows()).toEqual([['fx_basic', 'statustotalDocument ID', 'Collection', 'Composite']])
    expect(chips()).toEqual([
      ['status', 'ascending', 'ascending · status ASC'],
      ['total', 'descending', 'descending · total DESC'],
      ['Document ID', 'descending', 'descending · __name__ DESC'],
    ])
    expect(container.querySelector('tr.index')?.getAttribute('title')).toBe('(status ASC, total DESC, __name__ DESC)')
  })

  it('a field name stays as is in monospace, and the document ID is spelled out in words and dimmed', async () => {
    await render(indexesExplain('(bucket ASC, __name__ ASC)'))

    expect(container.querySelector('.field code.path')?.textContent).toBe('bucket')
    expect(container.querySelector('.name-field code')).toBeNull()
    expect(container.querySelector('.name-field .path')?.textContent).toBe('Document ID')
  })

  it('Collection group (lowercase g) from explain is a collection group too, with the original text in the tooltip', async () => {
    await render(indexesExplain('(__name__ ASC)', 'Collection group'), 'fx_group')

    expect(text('td.scope')).toBe('Collection group')
    expect(container.querySelector('td.scope')?.getAttribute('title')).toBe('Collection group')

    setLocale('ko')
    await render(indexesExplain('(__name__ ASC)', 'Collection group'), 'fx_group')
    expect(text('td.scope')).toBe('컬렉션 그룹')
  })

  it('an unknown direction word and a field without a direction are shown verbatim without an arrow, and the type is unknown', async () => {
    await render(indexesExplain('(tags CONTAINS, labels)'))

    expect(chips()).toEqual([
      ['tags CONTAINS', null, 'tags CONTAINS'],
      ['labels', null, 'labels'],
    ])
    expect(text('td.kind')).toBe('—')
  })

  it('help: pressing opens a line below the table, pressing again folds it, and only one is open at a time', async () => {
    await render(indexesExplain(['(bucket ASC, __name__ ASC)', '(status ASC, total DESC, __name__ DESC)']))

    const helpText = container.querySelector<HTMLElement>('.help-text')
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button.help')]

    // Two headers + the one row of an automatic index. Rows of composite indexes have none.
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Learn more about Fields indexed',
      'Learn more about Query scope',
      'Learn more about Automatic',
    ])
    expect(helpText?.hidden).toBe(true)
    expect(buttons[0]?.getAttribute('title')).toContain('__name__')

    await act(async () => {
      buttons[0]?.click()
    })
    expect(helpText?.hidden).toBe(false)
    expect(helpText?.textContent).toContain('Document ID (__name__)')
    expect(buttons[0]?.getAttribute('aria-expanded')).toBe('true')
    expect(buttons[0]?.getAttribute('aria-controls')).toBe(helpText?.id)

    await act(async () => {
      buttons[2]?.click()
    })
    expect(helpText?.textContent).toContain('single-field index for every field')
    expect(buttons[0]?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      buttons[2]?.click()
    })
    expect(helpText?.hidden).toBe(true)
  })
})

describe('language', () => {
  it('is in Korean when the console is in Korean, with field names and billing field names unchanged', async () => {
    setLocale('ko')

    await render(explainOf('count'))

    expect(summary()).toEqual([
      ['반환', '1'],
      ['과금 읽기', '1'],
      ['서버 시간', '6ms'],
    ])
    expect(text('.billing')).toBe('읽기 1 = 색인 항목 1,000개(읽기 1, 1,000개당 1)')
    expect(headers()).toEqual(['컬렉션 ID', '색인이 지정된 필드', '쿼리 범위', '종류'])
    expect(indexRows()).toEqual([['—', 'bucket문서 ID', '컬렉션', '자동 색인']])
    expect(chips()[0]?.[2]).toBe('오름차순 · bucket ASC')
  })
})

describe('analytics', () => {
  it('the card sends no analytics: the view button does', async () => {
    await render(explainOf('bigcoll'))
    await render(explainOf('bigcoll'))

    expect(mocks.trackUiView).not.toHaveBeenCalled()
  })
})
