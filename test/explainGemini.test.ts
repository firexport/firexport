/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { explainAnswerKey, readExplainAnswer } from '../entrypoints/app.content/firestore/explainGemini/answer'
import { explainQuestion } from '../entrypoints/app.content/firestore/explainGemini/question'
import {
  askExplainGemini,
  isAskingExplain,
  markExplainFixed,
  readExplainAsk,
  resetExplainGeminiForTest,
  stopExplainGemini,
  stopExplainGeminiIn,
} from '../entrypoints/app.content/firestore/explainGemini/store'
import type { ExplainAskRequest } from '../entrypoints/app.content/firestore/explainGemini/store'
import { countsOf } from '../entrypoints/app.content/firestore/jsQuery/counts'
import { requestLine, scriptExplainQuestion } from '../entrypoints/app.content/firestore/jsQuery/explainAsk'
import { addExplainEntry, explainEntryOf, NO_EXPLAINS } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryExplainRow } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import { askJsGemini, jsCodeRules, resetJsGeminiForTest } from '../entrypoints/app.content/firestore/jsQuery/gemini'
import { GEMINI_OPTIONS_KEY } from '../utils/geminiOptions'
import { MESSAGES } from '../utils/i18n/messages'

// **This is a regression test** for the ✦ of query explain, "Ask Gemini" (2026-12-19, firestore/explainGemini/). It is
// the spec of a new feature. What it protects:
//  - Question (question.ts): first a plain explanation within three sentences, then how to reduce it in one sentence,
//    the fix as one code block (not asked of the query builder), the index as one line of JSON (for scripts only on
//    Enterprise, never for the query builder). A script carries the code rules and the structure, but without "avoid
//    composite indexes". So that the text stays the same even though the console renders it as Markdown, blank lines
//    are removed, a backslash goes before `1. `, and backticks, link shapes, angle brackets and ampersands in our text
//    and in the explain are replaced. If the code is too long, the code and the line asking for a fix are left out.
//  - The request line of a script has the same field names and numbers as the row in the tab. A grouped row has its `*`
//    placeholders and the total time, and its explain is `first run:`.
//  - Reading the answer (answer.ts): text outside code blocks is paragraphs. The fixed code is the block that is a
//    finished script for a script, the first block for the editor, and none for the builder. Index JSON is cut out
//    whether it is at the end of a paragraph or in a code block. It looks fully written if the last thing is the end of
//    a sentence, finished code or closed JSON.
//  - Asking (store.ts): if an answer that looks fully written stays the same for 1 second and then for 2 more, it is
//    read before the console finishes and the panel is closed. Otherwise it is read when the console finishes. If
//    nothing was read, `empty` (the panel stays open); if the panel cannot be opened, `gemini`. ■ closes the panel and
//    removes the box. It is also removed when the user closes the panel. While asking, no other question is accepted,
//    nor while the Gemini field of the script is asking. There is one `explain_gemini` analytics event at the end of
//    each question.
//
// The console's Gemini panel is a fake (the same shape as in test/jsQuery.gemini.test.ts, measured 2026-12-11). The
// user's message is rendered as plain text (the real console renders Markdown; the characters are the same).
//
// **What this does not prove:** whether the real console renders our question character for character, and whether the
// real Gemini gives the plain explanation, the fixed code and the index JSON in that shape. Check those in the dev
// browser. The rendering of the box and the ✦ is in test/jsQuery.explainGemini.render.test.tsx.

const mocks = vi.hoisted(() => ({ trackConsoleTool: vi.fn() }))

vi.mock('../entrypoints/app.content/views', () => ({
  trackConsoleTool: mocks.trackConsoleTool,
}))

const KO = MESSAGES.ko.explainGemini.prompt
const EN = MESSAGES.en.explainGemini.prompt

describe('explainQuestion', () => {
  it('script (Enterprise): plain explanation, how to reduce it with fixed code, index JSON, code rules and structure, current code, request asked about, explain', () => {
    const question = explainQuestion(
      {
        surface: 'script',
        withIndex: true,
        rules: ['rule one', 'rule two'],
        structure: ['Database structure:', '- orders: status, total'],
        query: "const rows = await db.pipeline()\n\n  .collection('orders')\n  .execute()\nreturn rows",
        request: '파이프라인 orders · 1번 · 반환 5',
        explain: 'Execution:\n results returned: 5\n\nBilling:\n read units: 41',
      },
      KO,
    )

    expect(question).toBe(
      [
        '아래 코드가 보낸 Firestore 요청 하나의 쿼리 설명입니다. 쿼리 설명을 처음 보는 사람도 알도록 정말 쉽게 설명해 주세요.',
        `• ${KO.first}`,
        `• ${KO.reduce} ${KO.fixes.script}`,
        `• ${KO.enough}`,
        `• ${KO.index} ${KO.indexShape}`,
        `• ${KO.sdk}`,
        '• rule one',
        '• rule two',
        'Database structure:',
        '- orders: status, total',
        '',
        '지금 코드:',
        'const rows = await db.pipeline()',
        "  .collection('orders')",
        '  .execute()',
        'return rows',
        '',
        '물어보는 요청: 파이프라인 orders · 1번 · 반환 5',
        'Google의 쿼리 설명: Execution:',
        ' results returned: 5',
        'Billing:',
        ' read units: 41',
      ].join('\n'),
    )
  })

  it('query builder: asks for neither a fixed query nor an index, and has no code rules or request line', () => {
    const question = explainQuestion(
      {
        surface: 'builder',
        withIndex: false,
        rules: ['not included'],
        query: "orders · status == 'paid' · limit 50",
        request: 'not included',
        explain: '{\n  "readOperations": "50"\n}',
      },
      EN,
    )

    expect(question).toBe(
      [
        `${EN.heads.builder} ${EN.easy}`,
        `• ${EN.first}`,
        `• ${EN.reduce}`,
        `• ${EN.enough}`,
        '',
        'Query:',
        "orders · status == 'paid' · limit 50",
        '',
        "Google's query explanation: {",
        '  "readOperations": "50"',
        '}',
      ].join('\n'),
    )
  })

  it('query editor: the fixed query as one code block, and the index JSON line', () => {
    const lines = explainQuestion(
      { surface: 'editor', withIndex: true, query: 'db.orders.find({status: "paid"})', explain: 'Tree:' },
      EN,
    ).split('\n')

    expect(lines.slice(0, 5)).toEqual([
      `${EN.heads.editor} ${EN.easy}`,
      `• ${EN.first}`,
      `• ${EN.reduce} ${EN.fixes.editor}`,
      `• ${EN.enough}`,
      `• ${EN.index} ${EN.indexShape}`,
    ])
    expect(lines.slice(5)).toEqual([
      '',
      'Query:',
      'db.orders.find({status: "paid"})',
      '',
      "Google's query explanation: Tree:",
    ])
  })

  it('labels the explain of a grouped row as that of the first run', () => {
    const question = explainQuestion(
      { surface: 'script', withIndex: false, query: 'return 1', request: 'r', explain: '{}', isFirstRun: true },
      KO,
    )

    expect(question.split('\n').at(-1)).toBe('Google의 쿼리 설명: 첫 실행: {}')
  })

  it('leaves out the current code and the line asking for a fix if the code is empty because it was too long', () => {
    const lines = explainQuestion(
      { surface: 'script', withIndex: false, query: '', request: 'r', explain: '{}' },
      KO,
    ).split('\n')

    expect(lines).toContain(`• ${KO.reduce}`)
    expect(lines).not.toContain(KO.code)
    expect(lines.slice(-3)).toEqual(['', '물어보는 요청: r', 'Google의 쿼리 설명: {}'])
  })

  it('characters Markdown would change: removes blank lines of the explain, replaces backticks, links, angle brackets and ampersands, and puts a backslash in ordered list shapes, while code keeps its backticks', () => {
    const question = explainQuestion(
      {
        surface: 'script',
        withIndex: false,
        query: 'const a = `x`\n\n1. b',
        request: 'r',
        explain: 'latency: 14 ms (local <1 ms)\n\n`a` [b](c) & d\n2. e\n    deep',
      },
      KO,
    )
    const lines = question.split('\n')

    expect(lines.slice(lines.indexOf(KO.code))).toEqual([
      '지금 코드:',
      'const a = `x`',
      '1\\. b',
      '',
      '물어보는 요청: r',
      'Google의 쿼리 설명: latency: 14 ms (local ‹1 ms)',
      "'a' [b] (c) ＆ d",
      '2\\. e',
      '    deep',
    ])
  })

  it('our text has no characters the console would change as Markdown, in any language', () => {
    for (const locale of Object.values(MESSAGES)) {
      const words = locale.explainGemini.prompt
      const ours = [
        ...Object.values(words.heads),
        words.easy,
        words.first,
        words.reduce,
        ...Object.values(words.fixes),
        words.enough,
        words.index,
        words.indexShape,
        words.sdk,
        words.code,
        words.query,
        words.request('x'),
        words.explain('x'),
        words.firstRun('x'),
        words.times(1),
        words.times(3),
        words.sum('x'),
      ]

      for (const text of ours) {
        expect(text).not.toMatch(/[`<&]|\]\(|\n/)
        expect(text).not.toMatch(/^\s*\d+[.)]\s/)
      }
    }
  })
})

const BASE = 'https://firestore.googleapis.com/v1/projects/p/databases/%28default%29/documents'

type Request = Parameters<typeof explainEntryOf>[1]

const post = (path: string, body: unknown): Request => ({
  url: `${BASE}${path}?$alt=json%3Benum-encoding=int`,
  method: 'POST',
  headers: {},
  body: JSON.stringify(body),
})
const answer = (body: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(body) })
const metrics = (returned: number, reads: number) => ({
  planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(status ASC, __name__ ASC)' }] },
  executionStats: {
    resultsReturned: String(returned),
    executionDuration: '0.018s',
    readOperations: String(reads),
    debugStats: { index_entries_scanned: String(returned), documents_scanned: String(returned) },
  },
})
const query = (parent: string, status: string) =>
  post(`${parent}:runQuery`, {
    structuredQuery: {
      from: [{ collectionId: 'orders' }],
      where: { fieldFilter: { field: { fieldPath: 'status' }, op: 5, value: { stringValue: status } } },
      limit: 50,
    },
  })
const QUERY_ANSWER = answer([{ document: {} }, { document: {}, explainMetrics: metrics(50, 50) }])
const PIPELINE = post(':executePipeline', {
  structuredPipeline: { pipeline: { stages: [{ name: 'collection', args: [{ referenceValue: '/orders' }] }] } },
})
const STATS =
  'Execution:\n results returned: 5\n\nBilling:\n read units: 41\n\nTree:\n• Compute\n|  Execution:\n|   latency: 1,420.364 ms (local <1 ms)\n'
const PIPELINE_ANSWER = answer([
  { results: [{}, {}, {}, {}, {}], executionTime: 't', explainStats: { data: { value: STATS } } },
])

/** Adds the requests and responses to the rows in the order they were sent, exactly as a run does (runner.ts). */
function rowsOf(exchanges: [Request, ReturnType<typeof answer>][]): readonly JsQueryExplainRow[] {
  return exchanges.reduce((explains, [request, response], index) => {
    const entry = explainEntryOf(index + 1, request, response, countsOf(request, response))

    return entry === null ? explains : addExplainEntry(explains, entry)
  }, NO_EXPLAINS).rows
}

function only<T>(values: readonly T[]): T {
  expect(values).toHaveLength(1)

  return values[0] as T
}

describe('the question of a script (explainAsk.ts)', () => {
  it('the request asked about: the same field names and numbers as the row in the tab (Standard)', () => {
    const row = only(rowsOf([[query('', 'paid'), QUERY_ANSWER]]))

    expect(requestLine(row, false, MESSAGES.en)).toBe(
      "Query orders · status == 'paid' · limit 50 · once · Returned 50 · Billed reads 50 · Server time 18 ms",
    )
  })

  it('a grouped row: * where runs differ, the number of times, and the total time', () => {
    const row = only(
      rowsOf([
        [query('/shops/a', 'paid'), QUERY_ANSWER],
        [query('/shops/b', 'paid'), QUERY_ANSWER],
      ]),
    )

    expect(requestLine(row, false, MESSAGES.ko)).toBe(
      "쿼리 shops/*/orders · status == 'paid' · limit 50 · 2번 · 반환 100 · 과금 읽기 100 · 서버 시간 합 36ms",
    )
  })

  it('a pipeline (Enterprise): read units and latency', () => {
    const row = only(rowsOf([[PIPELINE, PIPELINE_ANSWER]]))

    expect(requestLine(row, true, MESSAGES.en)).toBe(
      'Pipeline orders · once · Returned 5 · Read units 41 · Latency 1,420.36 ms',
    )
  })

  it('the question: the code of the run, all code rules except the index rule, the index line on Enterprise, and the raw explain of the request', () => {
    const row = only(rowsOf([[PIPELINE, PIPELINE_ANSWER]]))
    const t = MESSAGES.ko
    const question =
      scriptExplainQuestion(
        { row, code: 'return 1', isEnterprise: true, structure: ['structure'], timeZone: 'Asia/Seoul' },
        t,
      ) ?? ''
    const lines = question.split('\n')
    const rules = jsCodeRules({ isEnterprise: true, timeZone: 'Asia/Seoul', withIndex: false }, t.jsQuery.gemini.prompt)

    expect(rules).not.toContain(t.jsQuery.gemini.prompt.index)
    expect(rules).toContain(t.jsQuery.gemini.prompt.pipeline)
    expect(lines).toContain(`• ${KO.index} ${KO.indexShape}`)
    expect(lines).toContain(`• ${KO.reduce} ${KO.fixes.script}`)
    expect(lines).toContain('structure')
    expect(lines).not.toContain(`• ${t.jsQuery.gemini.prompt.answer}`)
    expect(lines.slice(lines.indexOf(KO.code), lines.indexOf(KO.code) + 2)).toEqual(['지금 코드:', 'return 1'])
    expect(lines.find((line) => line.startsWith('물어보는 요청:'))).toBe(
      '물어보는 요청: 파이프라인 orders · 1번 · 반환 5 · 읽기 단위 41 · 지연 시간 1,420.36 ms',
    )
    expect(lines.slice(lines.indexOf('Google의 쿼리 설명: Execution:'))).toEqual([
      'Google의 쿼리 설명: Execution:',
      ' results returned: 5',
      'Billing:',
      ' read units: 41',
      'Tree:',
      '• Compute',
      '|  Execution:',
      '|   latency: 1,420.364 ms (local ‹1 ms)',
    ])
  })

  it('has no index line on Standard, and leaves out code too long for the question', () => {
    const row = only(rowsOf([[query('', 'paid'), QUERY_ANSWER]]))
    const question =
      scriptExplainQuestion({ row, code: 'x'.repeat(9_000), isEnterprise: false, structure: [] }, MESSAGES.ko) ?? ''

    expect(question).not.toContain(KO.indexShape)
    expect(question).not.toContain(KO.code)
    expect(question).not.toContain(KO.fixes.script)
  })
})

/** A code block as the console renders it: lines are `<br>`, indentation is `&nbsp;`, with a copy button beside it. */
function codeBlock(code: string): string {
  const lines = code
    .split('\n')
    .map((line) => escapeHtml(line).replace(/^ +/, (spaces) => '&nbsp;'.repeat(spaces.length)))
    .join('<br>')

  return `<fire-code-block><div class="fire-code-block">${lines}</div><button><span>content_copy</span></button></fire-code-block>`
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function response(html: string): HTMLElement {
  const element = document.createElement('div')

  element.className = 'helios-response'
  element.innerHTML = html

  return element
}

const FIXED = "const snap = await db.collection('orders').where('status', '==', 'paid').limit(20).get();\nreturn snap;"
const INDEX = '{"indexes":[{"collectionGroup":"orders","fields":[{"fieldPath":"status","order":"ASCENDING"}]}]}'

describe('readExplainAnswer', () => {
  it('text is one paragraph per block, the script is the code block that is a finished script, and it is complete if the last block ends a sentence', () => {
    const read = readExplainAnswer(
      response(
        `<p>It read all of orders.</p><ul><li><p>if you add where</p></li></ul>${codeBlock(FIXED)}<p>This change reduces it.</p>`,
      ),
      'script',
    )

    expect(read).toEqual({
      paragraphs: ['It read all of orders.', 'if you add where', 'This change reduces it.'],
      code: FIXED,
      index: null,
      isComplete: true,
    })
  })

  it('removes citation marks from paragraphs, which the console Gemini writes as text (measured 2026-12-19), and keeps a [1] attached to code', () => {
    const read = readExplainAnswer(
      response(
        '<p>20개까지 찾았습니다 [1]. 3개만 있어 읽기 3번이 나왔습니다[1, 2]. 13밀리초에 끝났습니다 [1][2].</p><p>It read 3 documents [3] and snap.docs[0] is the first.</p>',
      ),
      'script',
    )

    expect(read.paragraphs).toEqual([
      '20개까지 찾았습니다. 3개만 있어 읽기 3번이 나왔습니다. 13밀리초에 끝났습니다.',
      'It read 3 documents and snap.docs[0] is the first.',
    ])
    expect(read.isComplete).toBe(true)
  })

  it('text that stops in the middle of a sentence is still being written', () => {
    expect(readExplainAnswer(response('<p>It read all of orders and so</p>'), 'script').isComplete).toBe(false)
  })

  it('an answer ending in a code block is complete if the script is finished, not while it is being written', () => {
    expect(readExplainAnswer(response(`<p>Change it.</p>${codeBlock(FIXED)}`), 'script').isComplete).toBe(true)
    expect(
      readExplainAnswer(response(`<p>Change it.</p>${codeBlock('const a = [1,\n  2')}`), 'script').isComplete,
    ).toBe(false)
  })

  it('cuts out index JSON at the end of a paragraph, and is complete if it is closed', () => {
    const read = readExplainAnswer(response(`<p>An index on status reduces it. ${INDEX}</p>`), 'script')

    expect(read).toEqual({
      paragraphs: ['An index on status reduces it.'],
      code: null,
      index: INDEX,
      isComplete: true,
    })
  })

  it('index JSON in a code block is the index, not the fixed code', () => {
    const read = readExplainAnswer(response(`<p>Create an index.</p>${codeBlock(INDEX)}`), 'editor')

    expect(read).toMatchObject({ paragraphs: ['Create an index.'], code: null, index: INDEX, isComplete: true })
  })

  it('index JSON still being written is not complete', () => {
    const read = readExplainAnswer(response(`<p>Create it.</p>${codeBlock(INDEX.slice(0, 40))}`), 'script')

    expect(read.index).toBe(INDEX.slice(0, 40))
    expect(read.isComplete).toBe(false)
  })

  it('the query editor takes the first code block, complete only when all brackets are closed, and the query builder does not read code', () => {
    const fixed = 'db.orders.find({ status: "paid" }).limit(20)'

    expect(readExplainAnswer(response(`<p>a.</p>${codeBlock(fixed)}${codeBlock('b')}`), 'editor').code).toBe(fixed)
    expect(readExplainAnswer(response(`<p>a.</p>${codeBlock(fixed)}`), 'editor').isComplete).toBe(true)
    expect(readExplainAnswer(response(`<p>a.</p>${codeBlock('db.orders.find({')}`), 'editor').isComplete).toBe(false)
    expect(readExplainAnswer(response(`<p>a.</p>${codeBlock(fixed)}`), 'builder')).toMatchObject({
      paragraphs: ['a.'],
      code: null,
    })
  })

  it('the key is an empty string if there is nothing: no answer yet', () => {
    const read = readExplainAnswer(response(''), 'script')

    expect(read).toEqual({ paragraphs: [], code: null, index: null, isComplete: false })
    expect(explainAnswerKey(read)).toBe('')
    expect(explainAnswerKey(readExplainAnswer(response('<p>a.</p>'), 'script'))).not.toBe('')
  })
})

/**
 * A fake console: the rail button and the Gemini panel (chat screen). The user's message is rendered as plain text, and
 * the answer is rendered by `write`.
 */
function mountConsole({ hasRail = true }: { hasRail?: boolean } = {}) {
  document.body.innerHTML = `
    ${hasRail ? '<button data-test-id="chatButton"></button>' : ''}
    <helios-modal><fire-m3-sidebar class="is-closed">
      <div class="sidebar-header"><button class="close-button"></button></div>
      <div class="screen"></div>
    </fire-m3-sidebar></helios-modal>
  `

  const panel = document.querySelector('fire-m3-sidebar') as HTMLElement
  const screen = panel.querySelector('.screen') as HTMLElement
  const close = () => {
    panel.classList.replace('is-open', 'is-closed')
    screen.innerHTML = ''
  }

  panel.querySelector('.close-button')?.addEventListener('click', close)
  document.querySelector('button[data-test-id="chatButton"]')?.addEventListener('click', () => {
    if (panel.classList.contains('is-open')) {
      return
    }

    panel.classList.replace('is-closed', 'is-open')
    screen.innerHTML = `
      <div class="messages"></div>
      <fire-helios-input><form>
        <textarea name="message"></textarea>
        <button type="submit" data-test-id="sendMessageButton" disabled></button>
      </form></fire-helios-input>
    `

    const input = screen.querySelector('textarea') as HTMLTextAreaElement
    const send = screen.querySelector('button') as HTMLButtonElement

    input.addEventListener('input', () => {
      queueMicrotask(() => {
        send.disabled = input.value.trim() === '' || input.readOnly
      })
    })
    send.addEventListener('click', (event) => {
      event.preventDefault()
      add('is-user', `<p>${escapeHtml(input.value)}</p>`)
      input.value = ''
      input.readOnly = true
      send.disabled = true
    })
  })

  const add = (kind: string, html: string) => {
    const message = document.createElement('fire-helios-message')

    message.innerHTML = `<div class="helios-message ${kind}"><div class="helios-response">${html}</div></div>`
    screen.querySelector('.messages')?.append(message)

    return message.querySelector('.helios-response') as HTMLElement
  }

  return {
    input: () => screen.querySelector('textarea'),
    isOpen: () => panel.classList.contains('is-open'),
    close,
    /** Gemini starts writing; the input stays locked. Returns the response element so that it can be rewritten. */
    write: (html: string) => add('is-system', html),
    /** Gemini finishes; the input is unlocked. */
    finish: () => {
      ;(screen.querySelector('textarea') as HTMLTextAreaElement).readOnly = false
    },
  }
}

const KEY = 'demo/(default):run-1:row-1'
const QUESTION =
  "Below is the query explanation of one Firestore request the code sent.\nGoogle's query explanation: Billing: read units: 41"

function ask(rest: Partial<ExplainAskRequest> = {}) {
  askExplainGemini({ key: KEY, surface: 'script', edition: 'enterprise', prompt: async () => QUESTION, ...rest })
}

async function setAutoSend(autoSend: boolean) {
  await fakeBrowser.storage.local.set({ [GEMINI_OPTIONS_KEY]: { autoSend } })
}

const tracked = () => mocks.trackConsoleTool.mock.calls

beforeEach(() => {
  vi.useFakeTimers()
  fakeBrowser.reset()
  mocks.trackConsoleTool.mockReset()
  resetExplainGeminiForTest()
  resetJsGeminiForTest()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('askExplainGemini', () => {
  it('auto-send: an answer that looks complete and stays the same is read before the console finishes, and the panel is closed', async () => {
    const panel = mountConsole()

    await setAutoSend(true)
    ask()

    expect(readExplainAsk(KEY)).toEqual({ status: 'asking', wait: 'gemini' })
    expect(isAskingExplain()).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    expect(document.querySelector('.helios-message.is-user')?.textContent).toBe(QUESTION)

    panel.write(`<p>It read all of orders.</p>${codeBlock(FIXED)}<p>This change reduces it.</p>`)
    // Unchanged for 1 second → `answering`; if it then stays unchanged for 2 more seconds, it is read.
    await vi.advanceTimersByTimeAsync(2_500)
    expect(readExplainAsk(KEY)?.status).toBe('asking')
    await vi.advanceTimersByTimeAsync(1_000)

    expect(readExplainAsk(KEY)).toEqual({
      status: 'answered',
      answer: {
        paragraphs: ['It read all of orders.', 'This change reduces it.'],
        code: FIXED,
        index: null,
        isComplete: true,
      },
      fixed: null,
    })
    expect(panel.isOpen()).toBe(false)
    expect(isAskingExplain()).toBe(false)
    expect(tracked()).toEqual([
      [
        'explain_gemini',
        {
          surface: 'script',
          edition: 'enterprise',
          outcome: 'answered',
          auto_send: true,
          light_scan: false,
          fix: true,
          index: false,
        },
      ],
    ])
  })

  it('sending is up to the user: writes in the question and waits', async () => {
    const panel = mountConsole()

    ask()
    await vi.advanceTimersByTimeAsync(500)

    expect(panel.input()?.value).toBe(QUESTION)
    expect(readExplainAsk(KEY)).toEqual({ status: 'asking', wait: 'gemini' })
  })

  it('waits if more is written in the meantime, and reads an answer that does not look complete when the console finishes', async () => {
    const panel = mountConsole()

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)

    const written = panel.write('<p>It read all of orders and</p>')

    await vi.advanceTimersByTimeAsync(10_000)
    expect(readExplainAsk(KEY)?.status).toBe('asking')

    written.innerHTML = `<p>It read all of orders and with an index</p><p>${INDEX}</p>`
    panel.finish()
    await vi.advanceTimersByTimeAsync(250)

    expect(readExplainAsk(KEY)).toMatchObject({
      status: 'answered',
      answer: { paragraphs: ['It read all of orders and with an index'], code: null, index: INDEX },
    })
    expect(tracked()).toEqual([
      ['explain_gemini', expect.objectContaining({ outcome: 'answered', fix: false, index: true, auto_send: true })],
    ])
  })

  it('reads the changed answer if it changes within 2 seconds even though it looked complete', async () => {
    const panel = mountConsole()

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)

    const written = panel.write('<p>It read all of orders.</p>')

    await vi.advanceTimersByTimeAsync(2_000)
    written.innerHTML = '<p>It read all of orders.</p><p>There is nothing to reduce.</p>'
    await vi.advanceTimersByTimeAsync(1_000)
    expect(readExplainAsk(KEY)?.status).toBe('asking')
    await vi.advanceTimersByTimeAsync(3_500)

    expect(readExplainAsk(KEY)).toMatchObject({
      status: 'answered',
      answer: { paragraphs: ['It read all of orders.', 'There is nothing to reduce.'] },
    })
  })

  it('fails with `empty` if nothing was read from the answer, and leaves the panel open', async () => {
    const panel = mountConsole()

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)
    panel.write('')
    panel.finish()
    await vi.advanceTimersByTimeAsync(500)

    expect(readExplainAsk(KEY)).toEqual({ status: 'failed', failure: 'empty' })
    expect(panel.isOpen()).toBe(true)
    expect(tracked()).toEqual([
      ['explain_gemini', expect.objectContaining({ outcome: 'failed', failure_reason: 'empty' })],
    ])
  })

  it('fails with `gemini` if the panel cannot be opened, and also if the question cannot be made', async () => {
    mountConsole({ hasRail: false })
    ask()
    await vi.advanceTimersByTimeAsync(0)

    expect(readExplainAsk(KEY)).toEqual({ status: 'failed', failure: 'gemini' })

    resetExplainGeminiForTest()
    mountConsole()
    ask({
      prompt: async () => {
        throw new Error('no query explain')
      },
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(readExplainAsk(KEY)).toEqual({ status: 'failed', failure: 'gemini' })
    expect(tracked().map(([, props]) => props.failure_reason)).toEqual(['gemini', 'gemini'])
  })

  it('■ closes the panel and removes the box', async () => {
    const panel = mountConsole()

    ask()
    await vi.advanceTimersByTimeAsync(500)
    expect(panel.isOpen()).toBe(true)

    stopExplainGemini()

    expect(readExplainAsk(KEY)).toBeNull()
    expect(panel.isOpen()).toBe(false)
    expect(isAskingExplain()).toBe(false)
    expect(tracked()).toEqual([['explain_gemini', expect.objectContaining({ outcome: 'cancelled' })]])
  })

  it('also stops when the user closes the panel', async () => {
    const panel = mountConsole()

    ask()
    await vi.advanceTimersByTimeAsync(500)
    panel.close()
    await vi.advanceTimersByTimeAsync(500)

    expect(readExplainAsk(KEY)).toBeNull()
    expect(tracked()).toEqual([['explain_gemini', expect.objectContaining({ outcome: 'cancelled' })]])
  })

  it('when a new run removes the box, stops only the question of that run', async () => {
    mountConsole()
    ask()
    await vi.advanceTimersByTimeAsync(500)

    stopExplainGeminiIn('demo/(default):run-2:')
    expect(isAskingExplain()).toBe(true)

    stopExplainGeminiIn('demo/(default):run-1:')
    expect(isAskingExplain()).toBe(false)
    expect(readExplainAsk(KEY)).toBeNull()
  })

  it('accepts no other question while asking, nor while the Gemini field of the script is asking', async () => {
    mountConsole()
    ask()
    ask({ key: 'other' })

    expect(readExplainAsk('other')).toBeNull()

    resetExplainGeminiForTest()
    askJsGemini({
      key: 'demo/(default)',
      ask: 'x',
      asks: [],
      lines: null,
      isErrorFix: false,
      lastRun: 'none',
      prompt: async () => ({ text: 'x', collections: 0 }),
    })
    ask()

    expect(readExplainAsk(KEY)).toBeNull()
    expect(isAskingExplain()).toBe(false)
  })

  it('when reading the structure takes a light scan, the box says so and analytics records it', async () => {
    const panel = mountConsole()
    let scanned: () => void = () => {}

    await setAutoSend(true)
    ask({
      prompt: ({ onLightScan }) =>
        new Promise((resolve) => {
          onLightScan()
          scanned = () => resolve(QUESTION)
        }),
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(readExplainAsk(KEY)).toEqual({ status: 'asking', wait: 'structure' })

    scanned()
    await vi.advanceTimersByTimeAsync(500)
    panel.write('<p>It read everything.</p>')
    panel.finish()
    await vi.advanceTimersByTimeAsync(500)

    expect(tracked()).toEqual([['explain_gemini', expect.objectContaining({ outcome: 'answered', light_scan: true })]])
  })

  it('remembers what was inserted with Fix it this way, only for an answered box', async () => {
    const panel = mountConsole()
    const change = { before: 'a', count: 1, isNew: false, isFix: true }

    await setAutoSend(true)
    ask()
    markExplainFixed(KEY, change)
    expect(readExplainAsk(KEY)).toEqual({ status: 'asking', wait: 'gemini' })

    await vi.advanceTimersByTimeAsync(500)
    panel.write(`<p>Change it.</p>${codeBlock(FIXED)}`)
    panel.finish()
    await vi.advanceTimersByTimeAsync(500)
    markExplainFixed('other', change)
    markExplainFixed(KEY, change)

    expect(readExplainAsk(KEY)).toMatchObject({ status: 'answered', fixed: change })
  })
})
