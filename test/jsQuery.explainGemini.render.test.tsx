/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { askExplainGemini, resetExplainGeminiForTest } from '../entrypoints/app.content/firestore/explainGemini/store'
import { JsQueryExplain } from '../entrypoints/app.content/firestore/jsQuery/JsQueryExplain'
import type { JsExplainGemini } from '../entrypoints/app.content/firestore/jsQuery/JsQueryExplain'
import { countsOf } from '../entrypoints/app.content/firestore/jsQuery/counts'
import { addExplainEntry, explainEntryOf, NO_EXPLAINS } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryExplainRow, JsQueryExplains } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import { askJsGemini, resetJsGeminiForTest } from '../entrypoints/app.content/firestore/jsQuery/gemini'
import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import type { JsCodeChange } from '../entrypoints/app.content/firestore/jsQuery/review'
import type { GeminiAskPhase } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import { MESSAGES } from '../utils/i18n/messages'
import { click, mountChart, unmountCharts } from './helpers/chartDom'
import { flushAsync } from './helpers/firestoreApp'

// **This is a regression test.** The ✦ and the plain-language explanation box in the script's Query explain tab
// (2026-12-19). It is the spec of a new feature. It protects:
//  - ✦ appears only in rows that have an explanation (rows that expand), before the copy button. Its name is a tooltip
//    (`data-tip`).
//  - Pressing it expands that row and asks. At the very top of the expanded part (before the run rows and the summary)
//    is the waiting box (`Waiting for Gemini…` and ■). The asking ✦ has a spinning ring and its tooltip stays up as
//    `Waiting for the answer`; the other ✦ are disabled. They are also disabled while the script's Gemini field is
//    asking.
//  - ■ removes the box and stops (and closes the panel too).
//  - The answer: paragraphs of Gemini's text, `Fix it this way` only when the code in the answer differs from the code
//    of that run, and always `Follow up` (reopens the panel). After inserting it reads `✓ Fixed` (disabled), and once
//    that change is gone (undone) it is `Fix it this way` again.
//  - The ✦ of an answered row only expands it, and the ✦ of a row that got no answer asks again. A new run (the key
//    changes) removes the box.
//
// The console's Gemini panel is fake: the phases of asking are given by hand (handling the panel is covered by
// test/explainGemini.test.ts). The row data is real (explainRows.ts).
//
// **What this does not prove:** the looks (SCSS; the sizes and colors of the mockup), inserting into the editor and
// scrolling up to the editor card (`fixFromExplain` in JsQueryScreen.tsx; checked in the dev browser), and how it looks
// in the real console.

const gemini = vi.hoisted(() => ({
  asks: [] as {
    prompt: string
    options: { onPhase: (phase: GeminiAskPhase) => void; read?: (response: HTMLElement) => string }
  }[],
  closed: 0,
  opened: 0,
}))
const tracked = vi.hoisted(() => ({ tools: [] as unknown[][] }))

vi.mock('../entrypoints/app.content/firestore/quickQuery/consoleGemini', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/quickQuery/consoleGemini')>()),
  askConsoleGemini: (prompt: string, options: (typeof gemini.asks)[number]['options']) => {
    gemini.asks.push({ prompt, options })
  },
  closeGeminiPanel: () => {
    gemini.closed += 1
  },
  openGeminiPanel: () => {
    gemini.opened += 1

    return true
  },
}))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackConsoleTool: (...args: unknown[]) => tracked.tools.push(args),
}))

const EN = MESSAGES.en
const BASE = 'https://firestore.googleapis.com/v1/projects/p/databases/%28default%29/documents'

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
const answer = (body: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(body) })
const metrics = (returned: number) => ({
  planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(status ASC, __name__ ASC)' }] },
  executionStats: {
    resultsReturned: String(returned),
    executionDuration: '0.018s',
    readOperations: String(returned),
    debugStats: { index_entries_scanned: String(returned), documents_scanned: String(returned) },
  },
})
const query = (collection: string) =>
  post(':runQuery', { structuredQuery: { from: [{ collectionId: collection }], limit: 50 } })
const QUERY_ANSWER = answer([{ document: {} }, { document: {}, explainMetrics: metrics(50) }])

/** Adds the requests and responses to the rows in the order they were sent, exactly as a run does (runner.ts). */
function explainsOf(exchanges: [Request, ReturnType<typeof answer>][]): JsQueryExplains {
  return exchanges.reduce((explains, [request, response], index) => {
    const entry = explainEntryOf(index + 1, request, response, countsOf(request, response))

    return entry === null ? explains : addExplainEntry(explains, entry)
  }, NO_EXPLAINS)
}

/** Two queries (orders, users) and one document read. */
const EXPLAINS = explainsOf([
  [query('orders'), QUERY_ANSWER],
  [query('users'), QUERY_ANSWER],
  [get('/orders/a1'), answer({ name: 'projects/p/databases/(default)/documents/orders/a1', fields: {} })],
])
const CODE = "return await db.collection('orders').limit(50).get()"
const FIXED = "return await db.collection('orders').where('status', '==', 'paid').limit(50).get()"

type Screen = {
  container: HTMLDivElement
  asked: { row: JsQueryExplainRow; key: string }[]
  fixes: string[]
  /** The screen renders again, with a new run (`scope`) or a change in the editor (`change`). */
  rerender: (patch: { scope?: string; change?: JsCodeChange | null }) => Promise<void>
}

/**
 * The Query explain tab. The work of ✦ goes through the store as on the screen (JsQueryScreen.tsx), and inserting
 * returns one change.
 */
async function show({ fixResult = { before: CODE, count: 1, isNew: false, isFix: true } as JsCodeChange | null } = {}) {
  const asked: Screen['asked'] = []
  const fixes: string[] = []
  let props = { scope: 'demo/(default):run-1', change: null as JsCodeChange | null }
  const geminiOf = (): JsExplainGemini => ({
    scope: props.scope,
    code: CODE,
    change: props.change,
    onAsk: (row, key) => {
      asked.push({ row, key })
      askExplainGemini({ key, surface: 'script', edition: 'standard', prompt: async () => `question ${row.key}` })
    },
    onFix: (code) => {
      fixes.push(code)

      return fixResult
    },
    index: null,
  })
  const element = () => (
    <JsQueryExplain explains={EXPLAINS} isEnterprise={false} isRunning={false} gemini={geminiOf()} />
  )
  const mounted = await mountChart(element())

  return {
    container: mounted.container,
    asked,
    fixes,
    rerender: async (patch) => {
      props = { ...props, ...patch }
      await mounted.render(element())
    },
  } satisfies Screen
}

const items = (container: Element) => [...container.querySelectorAll('.qx-item')]
const gem = (item: Element) => item.querySelector<HTMLButtonElement>(':scope > .qx-row .qx-gem')
const opener = (item: Element) => item.querySelector<HTMLElement>(':scope > .qx-row[role="button"]')
const buttons = (root: ParentNode) => [...root.querySelectorAll('.qx-gx-acts button')].map((b) => b.textContent)

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing element')
  }

  return value
}

/** Presses ✦ and waits until the question reaches the Gemini panel. */
async function ask(item: Element) {
  await click(must(gem(item)))
  await flushAsync()
}

/** Gemini finishes the answer: reads its text with the store's reader and reports `answered`. */
async function answerWith(html: string) {
  const current = must(gemini.asks.at(-1))
  const response = document.createElement('div')

  response.innerHTML = html

  const text = current.options.read?.(response) ?? ''

  await act(async () => {
    current.options.onPhase({ phase: 'answered', text })
  })
}

function codeBlock(code: string): string {
  return `<fire-code-block><div class="fire-code-block">${code.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</div></fire-code-block>`
}

beforeEach(() => {
  fakeBrowser.reset()
  resetExplainGeminiForTest()
  resetJsGeminiForTest()
  resetFeatureSwitchesForTest()
  gemini.asks = []
  gemini.closed = 0
  gemini.opened = 0
  tracked.tools = []
})

afterEach(async () => {
  await unmountCharts()
})

describe('✦', () => {
  it('appears only before the copy button of rows with an explanation, and its name is a tooltip', async () => {
    const { container } = await show()
    const [orders, users, document] = items(container).map(must)

    expect([...must(orders?.querySelector('.qx-act')).querySelectorAll('button')].map((b) => b.className)).toEqual([
      'qx-gem',
      'qx-copy',
    ])
    expect(gem(must(users))).not.toBeNull()
    expect(gem(must(document))).toBeNull()
    expect(document?.querySelector('.qx-act')).toBeNull()

    const button = must(gem(must(orders)))

    expect(button.dataset.tip).toBe('Ask Gemini')
    expect(button.getAttribute('aria-label')).toBe('Ask Gemini')
    expect(button.disabled).toBe(false)
  })

  it('a click expands that row and asks, with the waiting box at the very top and the other ✦ disabled', async () => {
    const screen = await show()
    const [orders, users] = items(screen.container).map(must)

    await ask(must(orders))

    expect(screen.asked.map(({ key }) => key)).toEqual([`demo/(default):run-1:${screen.asked[0]?.row.key}`])
    expect(gemini.asks.map(({ prompt }) => prompt)).toEqual([`question ${screen.asked[0]?.row.key}`])
    expect(opener(must(orders))?.getAttribute('aria-expanded')).toBe('true')

    // The top of the expanded part: the box comes right after the row.
    const box = must(orders?.querySelector(':scope > .qx-row + .qx-gx'))

    expect(box.classList.contains('wait')).toBe(true)
    expect(box.querySelector('.qx-gx-wait')?.textContent).toBe(EN.quickQuery.geminiWaiting)
    expect(box.querySelector('.qx-gx-stop')?.getAttribute('aria-label')).toBe(EN.quickQuery.questionStop)

    const asking = must(gem(must(orders)))

    expect(asking.classList.contains('asking')).toBe(true)
    expect(asking.dataset.tip).toBe('Waiting for the answer')
    expect(asking.querySelector('.ring')).not.toBeNull()
    expect(must(gem(must(users))).disabled).toBe(true)
  })

  it('■ removes the box and stops, and closes the panel too', async () => {
    const screen = await show()
    const [orders, users] = items(screen.container).map(must)

    await ask(must(orders))
    await click(must(orders?.querySelector<HTMLElement>('.qx-gx-stop')))

    expect(orders?.querySelector('.qx-gx')).toBeNull()
    expect(gemini.closed).toBe(1)
    expect(must(gem(must(users))).disabled).toBe(false)
    expect(must(gem(must(orders))).classList.contains('asking')).toBe(false)
  })

  it("is disabled while the script's Gemini field is asking", async () => {
    const { container } = await show()

    await act(async () => {
      askJsGemini({
        key: 'demo/(default)',
        ask: 'x',
        asks: [],
        lines: null,
        isErrorFix: false,
        lastRun: 'none',
        prompt: async () => ({ text: 'x', collections: 0 }),
      })
    })

    expect(items(container).flatMap((item) => (gem(item)?.disabled ? ['off'] : gem(item) ? ['on'] : []))).toEqual([
      'off',
      'off',
    ])
  })
})

describe('explanation box', () => {
  it("the answer shows Gemini's text, Fix it this way when its code differs, and Follow up", async () => {
    const screen = await show()
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await answerWith(`<p>It read 50 orders.</p>${codeBlock(FIXED)}<p>Adding a where reduces that.</p>`)

    const box = must(orders.querySelector(':scope > .qx-row + .qx-gx'))

    expect(box.classList.contains('wait')).toBe(false)
    expect([...box.querySelectorAll('.qx-gx-body > p')].map((p) => p.textContent)).toEqual([
      'It read 50 orders.',
      'Adding a where reduces that.',
    ])
    expect(buttons(box)).toEqual(['Fix it this way', 'Follow up'])
    expect(gemini.closed).toBe(1)
  })

  it('Fix it this way becomes ✓ Fixed (disabled) after inserting', async () => {
    const change = { before: CODE, count: 1, isNew: false, isFix: true }
    const screen = await show({ fixResult: change })
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await answerWith(`<p>Here is the change.</p>${codeBlock(FIXED)}`)
    await click(must(orders.querySelector<HTMLElement>('.qx-gx-fix')))

    expect(screen.fixes).toEqual([FIXED])
    expect(tracked.tools.filter(([name]) => name === 'explain_gemini_fix')).toEqual([
      ['explain_gemini_fix', { surface: 'script' }],
    ])

    // Renders again with the change the screen inserted as the editor's change (jsQuery/review.ts; it is the same
    // object).
    await screen.rerender({ change })
    // The ✓ is an icon.
    expect(buttons(orders)).toEqual(['Fixed', 'Follow up'])
    expect(must(orders.querySelector<HTMLButtonElement>('.qx-gx-fix')).disabled).toBe(true)
    expect(orders.querySelector('.qx-gx-fix')?.classList.contains('done')).toBe(true)
  })

  it('✓ Fixed only while the inserted change is the one in the editor, and Fix it this way again once undone (no change)', async () => {
    const fixResult = { before: CODE, count: 1, isNew: false, isFix: true }
    const screen = await show({ fixResult })
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await answerWith(`<p>Here is the change.</p>${codeBlock(FIXED)}`)
    await click(must(orders.querySelector<HTMLElement>('.qx-gx-fix')))
    await screen.rerender({ change: fixResult })
    expect(buttons(orders)[0]).toBe('Fixed')

    await screen.rerender({ change: null })
    expect(buttons(orders)[0]).toBe('Fix it this way')

    // Another change (inserted by the Gemini field) does not belong to this box even while it is shown.
    await screen.rerender({ change: { ...fixResult } })
    expect(buttons(orders)[0]).toBe('Fix it this way')
  })

  it('stays Fix it this way when nothing could be inserted (no line changed)', async () => {
    const screen = await show({ fixResult: null })
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await answerWith(`<p>Here is the change.</p>${codeBlock(FIXED)}`)
    await click(must(orders.querySelector<HTMLElement>('.qx-gx-fix')))

    expect(buttons(orders)[0]).toBe('Fix it this way')
    expect(tracked.tools.filter(([name]) => name === 'explain_gemini_fix')).toEqual([])
  })

  it('only Follow up when the code in the answer equals the code of that run or there is no code', async () => {
    const screen = await show()
    const [orders, users] = items(screen.container).map(must)

    await ask(must(orders))
    await answerWith(`<p>It already reads only what it needs.</p>${codeBlock(CODE)}`)
    expect(buttons(must(orders))).toEqual(['Follow up'])

    await ask(must(users))
    await answerWith('<p>It already reads only what it needs.</p>')
    expect(buttons(must(users))).toEqual(['Follow up'])
    // There is only one box: asking from another row removes the earlier one.
    expect(orders?.querySelector('.qx-gx')).toBeNull()
  })

  it('Follow up opens the Gemini panel again', async () => {
    const screen = await show()
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await answerWith('<p>It read everything.</p>')
    await click(must(orders.querySelector<HTMLElement>('.qx-gx-more')))

    expect(gemini.opened).toBe(1)
  })

  it('shows that message without Follow up when the panel could not be opened, and the ✦ of that row asks again', async () => {
    const screen = await show()
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await act(async () => {
      must(gemini.asks.at(-1)).options.onPhase({ phase: 'unavailable' })
    })

    expect(orders.querySelector('.qx-gx-err')?.textContent).toBe(EN.quickQuery.geminiFailed)
    expect(buttons(orders)).toEqual([])

    await ask(orders)
    expect(gemini.asks).toHaveLength(2)
    expect(orders.querySelector('.qx-gx.wait')).not.toBeNull()
  })

  it('says the answer could not be read and shows Follow up when nothing was read from it', async () => {
    const screen = await show()
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await answerWith('')

    expect(orders.querySelector('.qx-gx-err')?.textContent).toBe("Couldn't read the answer")
    expect(buttons(orders)).toEqual(['Follow up'])
  })

  it('the ✦ of an answered row only expands it and does not ask again', async () => {
    const screen = await show()
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await answerWith('<p>It read everything.</p>')
    await click(must(opener(orders)))
    expect(orders.querySelector('.qx-gx')).toBeNull()

    await ask(orders)

    expect(gemini.asks).toHaveLength(1)
    expect(opener(orders)?.getAttribute('aria-expanded')).toBe('true')
    expect(orders.querySelector('.qx-gx-body > p')?.textContent).toBe('It read everything.')
  })

  it('a new run (another run) removes the box', async () => {
    const screen = await show()
    const orders = must(items(screen.container)[0])

    await ask(orders)
    await answerWith('<p>It read everything.</p>')
    await screen.rerender({ scope: 'demo/(default):run-2' })

    expect(screen.container.querySelector('.qx-gx')).toBeNull()
    expect(must(gem(orders)).classList.contains('asking')).toBe(false)
  })
})

// 2026-12-20: the switch in the popup (utils/featureSwitches.ts) is the same one as for the query builder and the query
// editor.
describe('features turned off', () => {
  it('removes ✦ and an open answer, and they return when it is turned on', async () => {
    await startFeatureSwitches()
    const { container } = await show()
    const [orders] = items(container).map(must)

    await ask(must(orders))
    expect(container.querySelector('.qx-gx-wait')).not.toBeNull()

    await act(async () => {
      await setFeatureOn('firestore/query/explain-gemini', false)
    })
    expect(container.querySelector('.qx-gem')).toBeNull()
    expect(container.querySelector('.qx-gx-wait')).toBeNull()

    await act(async () => {
      await setFeatureOn('firestore/query/explain-gemini', true)
    })
    expect(gem(must(orders))).not.toBeNull()
  })
})
