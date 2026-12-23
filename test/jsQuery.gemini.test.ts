/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  askJsGemini,
  fitsGemini,
  JS_GEMINI_CODE_MAX,
  JS_GEMINI_TEXT_MAX,
  jsGeminiPrompt,
  pickScript,
  readJsGemini,
  refuseLongJsCode,
  registerJsGeminiEditor,
  resetJsGeminiForTest,
  scriptEndOf,
  setJsGeminiText,
  stopJsGemini,
} from '../entrypoints/app.content/firestore/jsQuery/gemini'
import { jsQueryEditionOf, knownJsQueryEdition } from '../entrypoints/app.content/firestore/jsQuery/edition'
import type { JsGeminiAsk, JsGeminiFilled, JsGeminiRequest } from '../entrypoints/app.content/firestore/jsQuery/gemini'
import { codeBlocks } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import { GEMINI_OPTIONS_KEY } from '../utils/geminiOptions'
import { MESSAGES } from '../utils/i18n/messages'
import { stubImportBackground } from './helpers/importDialog'

// **This is a regression test.** Writing code with Gemini in scripts (2026-12-16, stage 3;
// firestore/jsQuery/gemini.ts). It is the spec of a new feature. It protects:
//  - The question: the code rules, a `db.pipeline()` line on Enterprise, the request to answer with one code block, the
//    current code (without blank lines), and what the user wrote. Our own text has no backticks (9 languages). Code
//    that is empty or too long is not included, and when it is too long nothing is asked at all (`too_long`). Nothing
//    is asked when the user wrote nothing, and what they wrote is sent as is up to 2,000 characters.
//  - The first code block in the answer that is a script replaces the whole editor, the panel closes and the field is
//    emptied. Even before the console finishes the answer, the code is used right away if it has stayed the same for a
//    moment and ends with an outermost `return`. Code that stopped halfway is not used. Otherwise it is used when the
//    answer finishes.
//  - With no code in the answer the result is `no_code`: the panel stays open and what the user wrote remains. If the
//    panel cannot be opened, it is `gemini`. If the user closes the panel or presses ■, it stops quietly. If the editor
//    of that database is gone (the user left the screen), it stops without filling anything in and leaves the panel
//    open.
//  - The analytics event `script_gemini` is sent once when one question ends and carries only the result, whether it
//    was sent automatically, and the reason.
//  - The edition is read through the admin API (`getDatabase`) and remembered per database. Without an account, or if
//    it cannot be read, it is unknown (null), and a failed read is not remembered.
//
// The console's Gemini panel is fake (the same shape as in test/quickQuery.consoleGemini.test.ts, measured 2026-12-11).
// The user's line is drawn as plain text (the real console draws it as markdown; the characters are the same). A code
// block in the answer is `.fire-code-block` of `fire-code-block` (lines are `<br>`, indentation is `&nbsp;`).
//
// **What this does not prove:** whether the real console draws our question (long text with code) character for
// character, the shape of a real Gemini answer (the DOM of its code blocks), and whether the real admin API gives
// `databaseEdition`. These are checked in the dev browser.

const mocks = vi.hoisted(() => ({ trackConsoleTool: vi.fn() }))

vi.mock('../entrypoints/app.content/views', () => ({
  trackConsoleTool: mocks.trackConsoleTool,
}))

const KO = MESSAGES.ko.jsQuery.gemini.prompt
const EN = MESSAGES.en.jsQuery.gemini.prompt
const KEY = 'demo/(default)'
const TARGET = { projectId: 'demo', databaseId: '(default)' }
const CODE = "const snap = await db.collection('orders').limit(20).get()\nreturn snap"
/** Gemini puts a semicolon at the end of each line without being asked (measured 2026-12-17). */
const ANSWER = [
  "const snap = await db.collection('orders').where('status', '==', 'paid').get();",
  'const totals = {};',
  'for (const doc of snap.docs) {',
  '  const { customer, amount } = doc.data();',
  '  totals[customer] = (totals[customer] ?? 0) + amount;',
  '}',
  'return Object.entries(totals).map(([customer, total]) => ({ customer, total }));',
].join('\n')

describe('jsGeminiPrompt', () => {
  it('Standard: rules, one code block, the current code, what the user wrote', () => {
    expect(jsGeminiPrompt({ request: '고객별 합계', code: CODE, isEnterprise: false }, KO)).toBe(
      [
        'Firestore Node.js Admin SDK(@google-cloud/firestore)로 아래 요청을 하는 코드를 써 주세요.',
        '- async 함수 본문만 씁니다. db(지금 데이터베이스), FieldValue, FieldPath, Filter, AggregateField, Timestamp, GeoPoint를 바로 쓸 수 있습니다.',
        '- 보여 줄 값을 return합니다.',
        `- ${KO.parents}`,
        `- ${KO.absent}`,
        `- ${KO.types}`,
        `- ${KO.keyedMaps}`,
        `- ${KO.copies}`,
        `- ${KO.objects}`,
        `- ${KO.index}`,
        '- require, import, fetch, onSnapshot은 쓸 수 없습니다.',
        '- JavaScript 코드 블록 하나로만 답해 주세요.',
        '- 지금 코드를 고치는 요청이면 필요한 줄만 바꾸고 나머지 줄은 글자 그대로 둔 전체 코드를 쓰고, 다른 일이면 새로 써 주세요.',
        '',
        '지금 코드:',
        "const snap = await db.collection('orders').limit(20).get()",
        'return snap',
        '',
        '요청: 고객별 합계',
      ].join('\n'),
    )
  })

  it('puts the db.pipeline() line among the rules on Enterprise', () => {
    const lines = (jsGeminiPrompt({ request: 'top customers', code: CODE, isEnterprise: true }, EN) ?? '').split('\n')

    expect(lines.slice(0, 15)).toEqual([
      EN.intro,
      `- ${EN.body}`,
      `- ${EN.pipeline}`,
      `- ${EN.result}`,
      `- ${EN.parents}`,
      `- ${EN.absent}`,
      `- ${EN.types}`,
      `- ${EN.keyedMaps}`,
      `- ${EN.copies}`,
      `- ${EN.objects}`,
      `- ${EN.index}`,
      `- ${EN.blocked}`,
      `- ${EN.answer}`,
      `- ${EN.change}`,
      '',
    ])
  })

  it('puts the time zone line before the index line when given one, and leaves it out otherwise', () => {
    const lines = (
      jsGeminiPrompt({ request: 'x', code: '', isEnterprise: false, timeZone: 'Asia/Seoul' }, KO) ?? ''
    ).split('\n')

    expect(lines.indexOf(`- ${KO.timeZone('Asia/Seoul')}`)).toBe(lines.indexOf(`- ${KO.index}`) - 1)
    expect(KO.timeZone('Asia/Seoul')).toContain('Asia/Seoul')
    expect(jsGeminiPrompt({ request: 'x', code: '', isEnterprise: false }, KO)).not.toContain('Asia/Seoul')
  })

  it('the rule lines have no characters the console turns into markdown, in every language', () => {
    for (const locale of Object.values(MESSAGES)) {
      const words = locale.jsQuery.gemini.prompt
      const rules = [
        words.parents,
        words.absent,
        words.types,
        words.keyedMaps,
        words.copies,
        words.objects,
        words.timeZone('Asia/Seoul'),
        words.index,
        words.structure,
        words.missing,
        words.keyedMap('a, b'),
      ]

      for (const rule of rules) {
        expect(rule).not.toMatch(/[`<&]|\]\(/)
      }
    }
  })

  it('drops blank lines and trailing spaces of the current code and keeps the indentation', () => {
    const prompt = jsGeminiPrompt(
      { request: 'x', code: 'const a = 1  \n\n\nfor (const b of c) {\n\n    total += b\n}\n', isEnterprise: false },
      EN,
    )

    expect(prompt).toContain(
      `${EN.current}\nconst a = 1\nfor (const b of c) {\n    total += b\n}\n\n${EN.request('x')}`,
    )
  })

  it('does not include code that is empty or too long', () => {
    const blank = jsGeminiPrompt({ request: 'x', code: ' \n\n', isEnterprise: false }, EN) ?? ''
    const long = jsGeminiPrompt(
      { request: 'x', code: `return '${'a'.repeat(JS_GEMINI_CODE_MAX)}'`, isEnterprise: false },
      EN,
    )

    expect(blank).not.toContain(EN.current)
    expect(blank.endsWith(`- ${EN.answer}\n\n${EN.request('x')}`)).toBe(true)
    expect(long).not.toContain(EN.current)
  })

  it('folds whitespace and replaces backticks in what the user wrote, and gives null when it is empty', () => {
    expect(jsGeminiPrompt({ request: '  `status`   이 paid  ', code: '', isEnterprise: false }, KO)).toContain(
      "요청: 'status' 이 paid",
    )
    expect(jsGeminiPrompt({ request: ' \n ', code: CODE, isEnterprise: false }, KO)).toBeNull()
  })

  it('sends what the user wrote as is up to 2,000 characters, so the last words are not lost', () => {
    const tail = ' but never delete anything'
    const request = `${'a'.repeat(JS_GEMINI_TEXT_MAX - tail.length)}${tail}`

    expect(JS_GEMINI_TEXT_MAX).toBe(2_000)
    expect(jsGeminiPrompt({ request, code: '', isEnterprise: false }, EN)).toContain(EN.request(request))
    expect(jsGeminiPrompt({ request: `${request}!`, code: '', isEnterprise: false }, EN)).not.toContain('anything!')
  })

  it('puts the structure after the rules and before the current code, with one blank line on each side', () => {
    const structure = [EN.structure, '- users: name(string)', '- users/{id}/orders: total(double)']
    const prompt = jsGeminiPrompt({ request: 'totals', code: 'return 1', isEnterprise: false, structure }, EN) ?? ''

    expect(prompt).toContain(
      `- ${EN.change}\n\n${EN.structure}\n- users: name(string)\n- users/{id}/orders: total(double)\n\n${EN.current}\nreturn 1`,
    )
    expect(jsGeminiPrompt({ request: 'totals', code: '', isEnterprise: false, structure }, EN)).toContain(
      `- users/{id}/orders: total(double)\n\n${EN.request('totals')}`,
    )
  })

  it('fixing: the last run comes after the current code, and an answer without code is allowed when there is nothing to fix', () => {
    const lastRun = [KO.lastRun, KO.returned('빈 객체')]
    const prompt =
      jsGeminiPrompt({ request: '왜 비었어', code: CODE, isEnterprise: false, lastRun, canDecline: true }, KO) ?? ''

    expect(prompt).toContain(`- ${KO.answer}\n- ${KO.change}\n- ${KO.decline}\n\n${KO.current}`)
    expect(prompt.endsWith(`return snap\n\n${KO.lastRun}\n결과: 빈 객체\n\n요청: 왜 비었어`)).toBe(true)
  })

  it('with selected lines, only those lines: sent as text, not numbers (dropping blank lines shifts the numbers), and without the decline line', () => {
    const prompt =
      jsGeminiPrompt(
        {
          request: '최근 30일만',
          code: CODE,
          isEnterprise: false,
          selected: ["const snap = await db.collection('orders').limit(20).get()", ''],
          canDecline: true,
        },
        KO,
      ) ?? ''

    expect(prompt).toContain(`- ${KO.selectedOnly}\n\n`)
    expect(prompt).not.toContain(KO.change)
    expect(prompt).not.toContain(KO.decline)
    expect(prompt).toContain(
      `return snap\n\n고른 줄:\nconst snap = await db.collection('orders').limit(20).get()\n\n요청: 최근 30일만`,
    )
  })

  it('without the current code (too long), the lines for fixing are absent too', () => {
    const code = `return '${'a'.repeat(JS_GEMINI_CODE_MAX)}'`
    const prompt =
      jsGeminiPrompt(
        { request: 'x', code, isEnterprise: false, selected: ['a'], lastRun: ['LAST'], canDecline: true },
        EN,
      ) ?? ''

    expect(fitsGemini(code)).toBe(false)
    expect(prompt).not.toContain(EN.change)
    expect(prompt).not.toContain(EN.selected)
    expect(prompt).not.toContain('LAST')
  })

  it.each(Object.keys(MESSAGES) as (keyof typeof MESSAGES)[])('%s: our own text has no backticks', (locale) => {
    const words = MESSAGES[locale].jsQuery.gemini.prompt
    const prompt = jsGeminiPrompt({ request: 'r', code: 'return 1', isEnterprise: true }, words) ?? ''

    expect(prompt).not.toContain('`')
    expect(prompt).toContain('db.pipeline()')
    expect(prompt).toContain('listDocuments()')
    expect(prompt).toContain('return 1')
  })
})

/**
 * The two opening characters of a template expression. Written literally, Biome takes them for a forgotten backtick (as
 * in test/console.export.test.ts).
 */
const EXPR = ['$', '{'].join('')

describe('scriptEndOf', () => {
  const DELETE = [
    "const snap = await db.collection('users').get();",
    'const old = snap.docs.filter((d) => {',
    "  return d.get('active') === false;",
    '});',
    'const batch = db.batch();',
    'old.forEach((d) => batch.delete(d.ref));',
    'await batch.commit();',
    'return old.length;',
  ].join('\n')

  it.each([
    ['finished code', ANSWER, 'closed'],
    ['a comment and an empty statement after finished code', 'return 1; // end\n;', 'closed'],
    ['no return', "const snap = await db.collection('orders').get()", 'open'],
    ['only a return inside a callback', 'const a = items.map((item) => {\n  return item;\n});', 'open'],
    ['only an early return', 'if (snap.empty) {\n  return [];\n}\nconst ids = [];', 'open'],
    ['stopped at an early return', 'if (snap.empty) return [];', 'open'],
    ['an open bracket', 'const a = items.map((item) => {\n  return item', 'open'],
    ['an unclosed string', "return db.collection('ord", 'open'],
    ['an unclosed block comment', 'return 1; /* next', 'open'],
    ['an unclosed template', ['return `', EXPR, 'a}'].join(''), 'open'],
    [
      'expressions inside a template and a nested template',
      ['return `', EXPR, 'a.map((x) => `', EXPR, 'x}`).join(`,`)}`;'].join(''),
      'closed',
    ],
    ['does not count brackets inside strings and comments', '// (\nreturn \')\' + "["; /* { */', 'closed'],
    [
      'does not count brackets inside a regular expression either',
      'return names.filter((name) => /[(]/.test(name));',
      'closed',
    ],
    ['mismatched brackets', 'return (a];', 'open'],
    ['return without a value', 'return', 'open'],
    ['a return without a semicolon may continue', 'const a = 1\nreturn Object.entries(totals)', 'return'],
    ['a function declaration follows the return', 'return main();\nasync function main() {\n  return 1;\n}', 'return'],
    ['not code', 'npm install firebase-admin', 'open'],
    ['empty', '', 'open'],
  ] as const)('%s', (_what, code, expected) => {
    expect(scriptEndOf(code)).toBe(expected)
  })

  it('does not take code for finished wherever the writing stops', () => {
    for (const code of [DELETE, ANSWER]) {
      const cuts = Array.from({ length: code.length }, (_, end) => code.slice(0, end))

      expect(cuts.filter((cut) => scriptEndOf(cut) === 'closed')).toEqual([])
      // Only inside the last return is it "may continue"; before that everything is open.
      expect(cuts.filter((cut) => scriptEndOf(cut) === 'return').every((cut) => /\nreturn [^\n]+$/.test(cut))).toBe(
        true,
      )
      expect(scriptEndOf(code)).toBe('closed')
    }
  })
})

/**
 * A fake console: the rail button and the Gemini panel (chat screen). The user's line is plain text, and `answer` draws
 * the answer.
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

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** A code block as the console renders it: lines are `<br>`, indentation is `&nbsp;`, with a copy button beside it. */
function codeBlock(code: string): string {
  const lines = code
    .split('\n')
    .map((line) => escapeHtml(line).replace(/^ +/, (spaces) => '&nbsp;'.repeat(spaces.length)))
    .join('<br>')

  return `<fire-code-block><div class="fire-code-block">${lines}</div><button><span>content_copy</span></button></fire-code-block>`
}

async function setAutoSend(autoSend: boolean) {
  await fakeBrowser.storage.local.set({ [GEMINI_OPTIONS_KEY]: { autoSend } })
}

/** The editor of that database. Records the code it receives. */
function editor(key = KEY, result: JsGeminiFilled = 'edit') {
  const filled: string[] = []
  const off = registerJsGeminiEditor(key, (code) => {
    filled.push(code)
    return result
  })

  return { filled, off }
}

/** A question with nothing about fixing: asked about code that was never run, without selecting lines. */
const PLAIN = { key: KEY, ask: 'x', asks: [], lines: null, isErrorFix: false, lastRun: 'none' as const }

function ask(request = 'total payments per customer, largest first', rest: Partial<JsGeminiRequest> = {}) {
  askJsGemini({
    ...PLAIN,
    ask: request,
    prompt: async () => ({
      text: jsGeminiPrompt({ request, code: CODE, isEnterprise: false }, KO) ?? '',
      collections: 0,
    }),
    ...rest,
  })
}

/** The fixing fields of the analytics event, as for `PLAIN`. */
const PLAIN_PROPS = { last_run: 'none', lines: false, error_fix: false }

function tracked() {
  return mocks.trackConsoleTool.mock.calls
}

beforeEach(() => {
  vi.useFakeTimers()
  fakeBrowser.reset()
  mocks.trackConsoleTool.mockReset()
  resetJsGeminiForTest()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('askJsGemini', () => {
  it('automatic sending: the field is locked while asking, and once the code in the answer is complete it fills the editor, closes the panel and empties the field before the console finishes', async () => {
    const panel = mountConsole()
    const { filled } = editor()

    await setAutoSend(true)
    setJsGeminiText('total payments per customer, largest first')
    ask()

    expect(readJsGemini()).toMatchObject({ status: 'asking', wait: 'gemini' })

    await vi.advanceTimersByTimeAsync(500)
    expect(document.querySelectorAll('.helios-message.is-user')).toHaveLength(1)

    panel.write(`<p>This adds up payments per customer.</p>${codeBlock(ANSWER)}<p>Try running it.</p>`)
    await vi.advanceTimersByTimeAsync(1_500)

    expect(filled).toEqual([ANSWER])
    expect(panel.isOpen()).toBe(false)
    expect(readJsGemini()).toEqual({ text: '', status: 'idle', wait: 'gemini', failure: null, lines: null })
    expect(tracked()).toEqual([
      [
        'script_gemini',
        { outcome: 'filled', auto_send: true, collections: '0', light_scan: false, ...PLAIN_PROPS, change: 'edit' },
      ],
    ])
  })

  it('sending by the user: writes the question in and focuses the field. The question is the current code and what the user wrote', async () => {
    const panel = mountConsole()

    editor()
    ask('last 7 days')
    await vi.advanceTimersByTimeAsync(250)

    expect(panel.input()?.value).toBe(jsGeminiPrompt({ request: 'last 7 days', code: CODE, isEnterprise: false }, KO))
    expect(document.activeElement).toBe(panel.input())
    expect(readJsGemini().status).toBe('asking')
  })

  it('waits for code still being written (unclosed brackets), and fills in the code as it is when the answer ends', async () => {
    const panel = mountConsole()
    const { filled } = editor()

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)

    const partial = 'const totals = {}\nfor (const doc of snap.docs) {\n  return doc'
    const response = panel.write(codeBlock(partial))

    await vi.advanceTimersByTimeAsync(3_000)
    expect(filled).toEqual([])

    response.innerHTML = codeBlock(`${partial}\n}`)
    panel.finish()
    await vi.advanceTimersByTimeAsync(250)

    expect(filled).toEqual([`${partial}\n}`])
    expect(tracked()).toEqual([
      [
        'script_gemini',
        { outcome: 'filled', auto_send: true, collections: '0', light_scan: false, ...PLAIN_PROPS, change: 'edit' },
      ],
    ])
  })

  it('does not fill in code whose writing paused for over 1 second, since a beginning that only reaches the return of a callback is not finished even with balanced brackets', async () => {
    const panel = mountConsole()
    const { filled } = editor()
    const lines = [
      "const snap = await db.collection('users').get();",
      'const old = snap.docs.filter((d) => {',
      "  return d.get('active') === false;",
      '});',
      'const batch = db.batch();',
      'old.forEach((d) => batch.delete(d.ref));',
      'await batch.commit();',
      'return old.length;',
    ]

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)

    const response = panel.write(codeBlock(lines.slice(0, 6).join('\n')))

    await vi.advanceTimersByTimeAsync(10_000)
    expect(filled).toEqual([])

    response.innerHTML = codeBlock(lines.join('\n'))
    await vi.advanceTimersByTimeAsync(1_500)
    expect(filled).toEqual([lines.join('\n')])
  })

  it('watches a return that ended without a semicolon a little longer, and fills in the continued code if it continues meanwhile', async () => {
    const panel = mountConsole()
    const { filled } = editor()
    const cut = 'const totals = {}\nreturn Object.entries(totals)'
    const whole = `${cut}\n  .map(([id, total]) => ({ id, total }))`

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)

    const response = panel.write(codeBlock(cut))

    await vi.advanceTimersByTimeAsync(1_700)
    expect(filled).toEqual([])

    response.innerHTML = codeBlock(whole)
    await vi.advanceTimersByTimeAsync(1_700)
    expect(filled).toEqual([])
    await vi.advanceTimersByTimeAsync(1_800)

    expect(filled).toEqual([whole])
    expect(readJsGemini().status).toBe('idle')
    expect(tracked()).toHaveLength(1)
  })

  it('does not fill anything in when ■ is pressed during that extra time', async () => {
    const panel = mountConsole()
    const { filled } = editor()

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)
    panel.write(codeBlock('return 1'))
    await vi.advanceTimersByTimeAsync(1_700)
    stopJsGemini()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(filled).toEqual([])
    expect(tracked()).toHaveLength(1)
  })

  it('fills in the code even when a shell command block comes first, and gives no_code when no block is code', async () => {
    const panel = mountConsole()
    const { filled } = editor()

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)
    panel.write(`${codeBlock('npm install firebase-admin')}${codeBlock('return 42;')}`)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(filled).toEqual(['return 42;'])

    ask()
    await vi.advanceTimersByTimeAsync(500)
    panel.write(codeBlock('npm install firebase-admin'))
    panel.finish()
    await vi.advanceTimersByTimeAsync(250)

    expect(filled).toEqual(['return 42;'])
    expect(readJsGemini()).toMatchObject({ status: 'failed', failure: 'no_code' })
    expect(panel.isOpen()).toBe(true)
  })

  it('does not ask when the code is too long: the panel stays closed, what the user wrote remains, and the reason is too_long', () => {
    const panel = mountConsole()
    const { filled } = editor()

    setJsGeminiText('by name')
    refuseLongJsCode({ ...PLAIN, isErrorFix: true, lastRun: 'error' })

    expect(panel.isOpen()).toBe(false)
    expect(filled).toEqual([])
    expect(readJsGemini()).toMatchObject({ text: 'by name', status: 'failed', failure: 'too_long' })
    expect(tracked()).toEqual([
      [
        'script_gemini',
        {
          outcome: 'failed',
          auto_send: false,
          collections: '0',
          light_scan: false,
          ...PLAIN_PROPS,
          last_run: 'error',
          error_fix: true,
          failure_reason: 'too_long',
        },
      ],
    ])
  })

  it('no_code when the answer has no code block: the panel stays open and what the user wrote remains', async () => {
    const panel = mountConsole()
    const { filled } = editor()

    await setAutoSend(true)
    setJsGeminiText('send a welcome email')
    ask('send a welcome email')
    await vi.advanceTimersByTimeAsync(500)

    panel.write('<p>Firestore code cannot send email.</p>')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(readJsGemini().status).toBe('asking')

    panel.finish()
    await vi.advanceTimersByTimeAsync(250)

    expect(filled).toEqual([])
    expect(panel.isOpen()).toBe(true)
    expect(readJsGemini()).toEqual({
      text: 'send a welcome email',
      status: 'failed',
      wait: 'gemini',
      failure: 'no_code',
      lines: null,
    })
    expect(tracked()).toEqual([
      [
        'script_gemini',
        {
          outcome: 'failed',
          auto_send: true,
          collections: '0',
          light_scan: false,
          ...PLAIN_PROPS,
          failure_reason: 'no_code',
        },
      ],
    ])

    // Editing the field removes the failure line.
    setJsGeminiText('people who signed up yesterday')
    expect(readJsGemini()).toMatchObject({ status: 'idle', failure: null })
  })

  it('gemini when Gemini cannot be opened', async () => {
    mountConsole({ hasRail: false })
    editor()
    ask()
    await vi.advanceTimersByTimeAsync(0)

    expect(readJsGemini()).toMatchObject({ status: 'failed', failure: 'gemini' })
    expect(tracked()).toEqual([
      [
        'script_gemini',
        {
          outcome: 'failed',
          auto_send: false,
          collections: '0',
          light_scan: false,
          ...PLAIN_PROPS,
          failure_reason: 'gemini',
        },
      ],
    ])
  })

  it('stops quietly when the user closes the panel or presses ■, and what they wrote remains', async () => {
    const panel = mountConsole()

    editor()
    setJsGeminiText('totals')
    ask('totals')
    await vi.advanceTimersByTimeAsync(250)
    panel.close()
    await vi.advanceTimersByTimeAsync(250)

    expect(readJsGemini()).toMatchObject({ text: 'totals', status: 'idle', failure: null })

    mountConsole()
    ask('totals')
    await vi.advanceTimersByTimeAsync(250)
    stopJsGemini()

    expect(readJsGemini()).toMatchObject({ text: 'totals', status: 'idle' })
    expect(tracked()).toEqual([
      [
        'script_gemini',
        { outcome: 'cancelled', auto_send: false, collections: '0', light_scan: false, ...PLAIN_PROPS },
      ],
      [
        'script_gemini',
        { outcome: 'cancelled', auto_send: false, collections: '0', light_scan: false, ...PLAIN_PROPS },
      ],
    ])
  })

  it('stops without filling anything in when the editor of that database is gone, and leaves the panel open', async () => {
    const panel = mountConsole()
    const { off } = editor()
    const other = editor('demo/other')

    await setAutoSend(true)
    ask()
    await vi.advanceTimersByTimeAsync(500)
    off()
    panel.write(codeBlock(ANSWER))
    await vi.advanceTimersByTimeAsync(1_500)

    expect(other.filled).toEqual([])
    expect(panel.isOpen()).toBe(true)
    expect(readJsGemini()).toMatchObject({ status: 'idle', failure: null })
    expect(tracked()).toEqual([
      ['script_gemini', { outcome: 'cancelled', auto_send: true, collections: '0', light_scan: false, ...PLAIN_PROPS }],
    ])
  })

  it('structure during a light read because the structure is incomplete, gemini once the question is ready, and the event carries the number of collections included and the light scan', async () => {
    const panel = mountConsole()
    let release: () => void = () => {}

    editor()
    await setAutoSend(true)
    askJsGemini({
      ...PLAIN,
      prompt: async ({ onLightScan }) => {
        onLightScan()
        await new Promise<void>((resolve) => {
          release = resolve
        })

        return { text: jsGeminiPrompt({ request: 'x', code: CODE, isEnterprise: false }, KO) ?? '', collections: 12 }
      },
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(readJsGemini()).toMatchObject({ status: 'asking', wait: 'structure' })

    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(readJsGemini()).toMatchObject({ status: 'asking', wait: 'gemini' })

    await vi.advanceTimersByTimeAsync(500)
    panel.write(codeBlock(ANSWER))
    await vi.advanceTimersByTimeAsync(1_500)

    expect(tracked()).toEqual([
      [
        'script_gemini',
        { outcome: 'filled', auto_send: true, collections: '11-100', light_scan: true, ...PLAIN_PROPS, change: 'edit' },
      ],
    ])
  })

  it('asked with selected lines: those lines show while asking, the editor receives that question too, and the event says only whether lines were selected, without their numbers', async () => {
    const panel = mountConsole()
    const received: JsGeminiAsk[] = []

    registerJsGeminiEditor(KEY, (_code, request) => {
      received.push(request)
      return 'new'
    })
    await setAutoSend(true)
    ask('only these lines', { lines: { from: 5, to: 6 }, asks: ['totals'], lastRun: 'empty' })
    expect(readJsGemini().lines).toEqual({ from: 5, to: 6 })

    await vi.advanceTimersByTimeAsync(500)
    panel.write(codeBlock(ANSWER))
    await vi.advanceTimersByTimeAsync(1_500)

    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ ask: 'only these lines', asks: ['totals'], lines: { from: 5, to: 6 } })
    expect(readJsGemini().lines).toBeNull()
    expect(tracked()[0]?.[1]).toMatchObject({ outcome: 'filled', lines: true, last_run: 'empty', change: 'new' })
  })

  it('same_code when the code in the answer equals the current code: the panel stays open and what the user wrote remains', async () => {
    const panel = mountConsole()

    editor(KEY, 'same')
    await setAutoSend(true)
    setJsGeminiText('why does it come out like this')
    ask('why does it come out like this')
    await vi.advanceTimersByTimeAsync(500)
    panel.write(codeBlock(`${CODE};`))
    await vi.advanceTimersByTimeAsync(1_500)

    expect(panel.isOpen()).toBe(true)
    expect(readJsGemini()).toMatchObject({
      text: 'why does it come out like this',
      status: 'failed',
      failure: 'same_code',
    })
  })

  it.each([
    ['done', 'declined'],
    ['empty', 'declined'],
    ['stopped', 'declined'],
    ['error', 'no_code'],
    ['none', 'no_code'],
  ] as const)('an answer without code: when the last run is %s, %s', async (lastRun, failure) => {
    const panel = mountConsole()

    editor()
    await setAutoSend(true)
    ask('why is it empty', { lastRun })
    await vi.advanceTimersByTimeAsync(500)
    panel.write('<p>There are no documents in specialties.</p>')
    panel.finish()
    await vi.advanceTimersByTimeAsync(250)

    expect(readJsGemini()).toMatchObject({ status: 'failed', failure })
    expect(panel.isOpen()).toBe(true)
    // An answer saying there is nothing to fix is not counted as a failure.
    expect(tracked()[0]?.[1]).toMatchObject(
      failure === 'declined' ? { outcome: 'answered' } : { outcome: 'failed', failure_reason: 'no_code' },
    )
  })

  it('gemini when the question cannot be built', async () => {
    mountConsole()
    askJsGemini({ ...PLAIN, prompt: () => Promise.reject(new Error('empty request')) })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await vi.advanceTimersByTimeAsync(0)

    expect(readJsGemini()).toMatchObject({ status: 'failed', failure: 'gemini' })
  })
})

describe('codeBlocks', () => {
  it('the text of each code block, with lines and indentation restored and the copy button left out, or an empty array when there is none', () => {
    const response = document.createElement('div')

    response.innerHTML = `<p>Explanation</p>${codeBlock('if (a) {\n  return 1\n}\n\n')}${codeBlock('return 2')}`
    expect(codeBlocks(response)).toEqual(['if (a) {\n  return 1\n}', 'return 2'])

    response.innerHTML = '<p>No code</p>'
    expect(codeBlocks(response)).toEqual([])
  })
})

describe('pickScript', () => {
  it.each([
    ['the only one there is', ['return 1'], 'return 1'],
    ['the first when both are scripts', ['return 1;', 'return 2;'], 'return 1;'],
    ['skips shell commands', ['npm install firebase-admin', 'return 42'], 'return 42'],
    ['skips one-word commands too', ['ls', 'return 42'], 'return 42'],
    ['skips index JSON', ['{ "indexes": [] }', '[{ "a": 1 }]', 'return 42'], 'return 42'],
    [
      'finished code after a fragment',
      ["const q = db.collection('users');", 'const a = 1;\nreturn a;'],
      'const a = 1;\nreturn a;',
    ],
    [
      'the first code when none has a return',
      ['firebase deploy', 'console.log(1);', 'console.log(2);'],
      'console.log(1);',
    ],
    ['code with broken syntax is code too', ['npm i', 'const a = await db.doc(;'], 'const a = await db.doc(;'],
    ['a first block still being written', ['const snap = await db.coll'], 'const snap = await db.coll'],
    ['no code', ['npm install firebase-admin', '{ "indexes": [] }'], ''],
    ['no blocks', [], ''],
  ] as const)('%s', (_what, blocks, expected) => {
    expect(pickScript(blocks)).toBe(expected)
  })
})

describe('jsQueryEditionOf', () => {
  it('from databaseEdition of the admin API, read once per database', async () => {
    vi.useRealTimers()

    const sent = stubImportBackground({
      firestoreRead: () => ({ data: { account: 'dev@example.com', result: { databaseEdition: 'ENTERPRISE' } } }),
    })

    expect(knownJsQueryEdition(KEY)).toBeNull()

    await expect(jsQueryEditionOf(KEY, TARGET, 'dev@example.com')).resolves.toBe(true)
    await expect(jsQueryEditionOf(KEY, TARGET, 'dev@example.com')).resolves.toBe(true)

    expect(knownJsQueryEdition(KEY)).toBe(true)

    expect(sent).toEqual([
      {
        type: 'firestoreRead',
        data: { account: 'dev@example.com', target: TARGET, request: { op: 'getDatabase' } },
      },
    ])
  })

  it('false for Standard, null without asking when there is no account, and null when it cannot be read, in which case it reads again next time', async () => {
    vi.useRealTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})

    let answer: () => unknown = () => ({ data: { account: 'a', result: { databaseEdition: 'STANDARD' } } })
    const sent = stubImportBackground({ firestoreRead: () => answer() })

    await expect(jsQueryEditionOf('demo/std', TARGET, null)).resolves.toBeNull()
    expect(sent).toEqual([])

    await expect(jsQueryEditionOf('demo/std', TARGET, 'a')).resolves.toBe(false)

    answer = () => ({ error: { name: 'GoogleApiError', message: 'PERMISSION_DENIED' } })
    await expect(jsQueryEditionOf('demo/denied', TARGET, 'a')).resolves.toBeNull()
    expect(knownJsQueryEdition('demo/std')).toBe(false)
    expect(knownJsQueryEdition('demo/denied')).toBeNull()

    answer = () => ({ data: { account: 'a', result: { databaseEdition: 'ENTERPRISE' } } })
    await expect(jsQueryEditionOf('demo/denied', TARGET, 'a')).resolves.toBe(true)
  })
})
