/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CompleteFilter, CompleteQuery } from '../entrypoints/app.content/firestore/editorQuery'
import { blockText } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import type { GeminiAskPhase } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import {
  builderCurrentFilter,
  currentFilterOfComplete,
  editorCurrentFilter,
  rememberEditorWrite,
} from '../entrypoints/app.content/firestore/quickQuery/currentFilter'
import {
  builderQueryString,
  builderUrlWith,
  quickFilterOf,
  quickShapeOfBuilderText,
} from '../entrypoints/app.content/firestore/quickQuery/encode'
import { readPanelFilter } from '../entrypoints/app.content/firestore/quickQuery/panelFilter'
import {
  cleanQuestion,
  parseQuestionAnswer,
  questionPrompt,
} from '../entrypoints/app.content/firestore/quickQuery/question'
import {
  askQuestion,
  readQuestion,
  resetQuestionForTest,
  setQuestionText,
  stopQuestion,
} from '../entrypoints/app.content/firestore/quickQuery/questionStore'
import type { QuestionRequest } from '../entrypoints/app.content/firestore/quickQuery/questionStore'
import type { QuickRunResult } from '../entrypoints/app.content/firestore/quickQuery/run'
import { isListOp } from '../entrypoints/app.content/firestore/quickQuery/support'
import { MESSAGES } from '../utils/i18n/messages'
import { en } from '../utils/i18n/messages/en'

// The **natural language field** of quick queries and **"Save current filter"** (2026-12-11), written as the spec of
// the new behavior.
//
// - The question (question.ts): the collection, the fields seen, the shape of the answer, the rules of the place and
//   the request, one per line. No language has a backtick in it (the answer could not be found; the header comment of
//   question.ts).
// - Reading the answer: the first query JSON in the text, into the shape of a quick query. Operators can be symbols,
//   names or Firestore's text; a single-value operator with a list becomes a list operator; the document ID follows the
//   dialect.
// - The current filter: `query` in the URL of the query builder (the reverse of builderQueryString); in the editor only
//   when the text is exactly what we inserted; in the panel the fields and the query text of the card (measured
//   2026-12-11: that text does not escape strings).
// - The one question (questionStore.ts): when the answer is complete, it closes Gemini and runs the query in that
//   place. If it cannot, it reopens the place and says why. Stopping and closing are quiet.
//
// Not covered here: answers of the real console Gemini (the shape of the Markdown is checked with a fake panel in
// quickQuery.consoleGemini.test.ts), when the query text of the real filter card changes (Angular's scheduler, which is
// slow in a background tab), and the press that reopens the card (`openFilterCard` in panelFilter.ts).

const mocks = vi.hoisted(() => ({
  askConsoleGemini: vi.fn(
    (
      _prompt: string,
      _options: { autoSend: boolean; signal: AbortSignal; onPhase: (phase: GeminiAskPhase) => void },
    ) => {},
  ),
  closeGeminiPanel: vi.fn((): boolean => true),
  trackConsoleTool: vi.fn(),
  readGeminiOptions: vi.fn(async () => ({ autoSend: true })),
  readEditorText: vi.fn((): { ok: true; text: string } | { ok: false; reason: 'missing' } => ({
    ok: false,
    reason: 'missing',
  })),
}))

vi.mock('../entrypoints/app.content/firestore/quickQuery/consoleGemini', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/quickQuery/consoleGemini')>()),
  askConsoleGemini: mocks.askConsoleGemini,
  closeGeminiPanel: mocks.closeGeminiPanel,
}))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackConsoleTool: mocks.trackConsoleTool,
}))

vi.mock('../utils/geminiOptions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/geminiOptions')>()),
  readGeminiOptions: mocks.readGeminiOptions,
}))

vi.mock('../entrypoints/app.content/firestore/consoleEditor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/consoleEditor')>()),
  readEditorText: mocks.readEditorText,
}))

const texts = en.quickQuery

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  resetQuestionForTest()
  vi.clearAllMocks()
  document.body.replaceChildren()
})

describe('the question: questionPrompt', () => {
  it('query builder: the collection, the fields seen (without repeats, empty ones and backticks), the shape, __name__ as the document ID, and the request collapsed to one line', () => {
    const prompt = questionPrompt(
      {
        question: '  paid   orders\n newest `first` ',
        collection: 'orders',
        fields: ['status', ' status ', '', 'createdAt', 'a`b'],
        surface: 'builder',
      },
      texts,
    )

    expect(prompt?.split('\n')).toEqual([
      'Turn the request below into one Firestore query.',
      'Collection: orders',
      'Fields seen in this collection: status, createdAt',
      '',
      `Reply with one JSON object in a code block, shaped like this: {"filters":[{"field":"status","op":"==","value":"paid"}],"sorts":[{"field":"createdAt","direction":"desc"}],"limit":10}`,
      `- ${texts.questionPrompt.ops}`,
      `- ${texts.questionPrompt.values}`,
      '- The document ID is the field __name__.',
      `- ${texts.questionPrompt.omit}`,
      `- ${texts.questionPrompt.decline}`,
      '',
      "Request: paid orders newest 'first'",
    ])
  })

  it('the panel has its own rules instead of the document ID line, MongoDB compatibility has _id and its rules, and without fields that line is left out', () => {
    const panel = questionPrompt({ question: 'cheap', collection: 'items', fields: [], surface: 'panel' }, texts) ?? ''
    const mongo =
      questionPrompt({ question: 'cheap', collection: 'items', fields: [], surface: 'editor_mongo' }, texts) ?? ''

    expect(panel).toContain(`- ${texts.questionPrompt.panel}`)
    expect(panel).not.toContain('document ID is')
    expect(panel).not.toContain('Fields seen')
    expect(mongo).toContain('- The document ID is the field _id.')
    expect(mongo).toContain(`- ${texts.questionPrompt.mongo}`)
  })

  it('does not ask when the request is empty', () => {
    expect(cleanQuestion(' \n ')).toBeNull()
    expect(questionPrompt({ question: '   ', collection: 'a', fields: [], surface: 'builder' }, texts)).toBeNull()
  })

  it('has no backtick in the question of any language: if the line of the user became a code block, the answer could not be found', () => {
    for (const messages of Object.values(MESSAGES)) {
      for (const surface of ['panel', 'builder', 'editor_native', 'editor_mongo'] as const) {
        const prompt = questionPrompt(
          { question: 'x', collection: 'users', fields: ['name'], surface },
          messages.quickQuery,
        )

        expect(prompt).not.toBeNull()
        expect(prompt).not.toContain('`')
      }
    }
  })
})

describe('reading the answer: parseQuestionAnswer', () => {
  it('a code block in the text, also when indented with no-break spaces', () => {
    const answer = [
      'Here is the query:',
      '{',
      '  "filters": [{"field": "price", "op": ">", "value": 1000}],',
      '  "sorts": [{"field": "price", "direction": "desc"}],',
      '  "limit": 20',
      '}',
      'It sorts by price.',
    ].join('\n')

    expect(parseQuestionAnswer(answer, 'builder')).toEqual({
      filters: [{ field: 'price', op: 'gt', type: 'number', value: '1000' }],
      sorts: [{ field: 'price', direction: 'desc' }],
      limit: 20,
    })
  })

  it('operators are symbols, names or the text of Firestore; a single-value operator with a list becomes a list operator, or takes the value if there is only one', () => {
    const shape = parseQuestionAnswer(
      JSON.stringify({
        filters: [
          { field: 'status', op: '==', value: ['paid', 'shipped'] },
          { field: 'kind', op: 'EQ', value: ['a'] },
          { field: 'tags', op: 'array-contains', value: 'x' },
          { field: 'size', op: 'NOT IN', value: [1, 2] },
        ],
      }),
      'builder',
    )

    expect(shape?.filters).toEqual([
      { field: 'status', op: 'in', type: 'string', value: '"paid", "shipped"' },
      { field: 'kind', op: 'eq', type: 'string', value: 'a' },
      { field: 'tags', op: 'array_contains', type: 'string', value: 'x' },
      { field: 'size', op: 'not_in', type: 'number', value: '1, 2' },
    ])
  })

  it('wraps the strings of a list in quotes and escapes quotes and backslashes: a value with a comma is still one element', () => {
    const shape = parseQuestionAnswer(
      '{"filters":[{"field":"name","op":"in","value":["a\\"b\\\\c","c,d"]}]}',
      'builder',
    )

    expect(shape?.filters).toEqual([{ field: 'name', op: 'in', type: 'string', value: '"a\\"b\\\\c", "c,d"' }])
  })

  it('a sort with only a name is ascending, and asc and descending work as directions; a limit can come as text, and below 1 or a decimal counts as missing', () => {
    expect(
      parseQuestionAnswer('{"sorts":["name",{"field":"age","direction":"DESCENDING"}],"limit":"25"}', 'builder'),
    ).toEqual({
      filters: [],
      sorts: [
        { field: 'name', direction: 'asc' },
        { field: 'age', direction: 'desc' },
      ],
      limit: 25,
    })
    expect(parseQuestionAnswer('{"sorts":["name"],"limit":0}', 'builder')).toEqual({
      filters: [],
      sorts: [{ field: 'name', direction: 'asc' }],
    })
    expect(parseQuestionAnswer('{"sorts":["name"],"limit":1.5}', 'builder')?.limit).toBeUndefined()
    expect(parseQuestionAnswer('{"sorts":[{"field":"age","direction":"up"}]}', 'builder')).toBeNull()
  })

  it('the document ID in MongoDB compatibility is _id', () => {
    expect(parseQuestionAnswer('{"sorts":[{"field":"__name__","direction":"desc"}]}', 'editor_mongo')?.sorts).toEqual([
      { field: '_id', direction: 'desc' },
    ])
  })

  it('does not count braces inside strings, and picks the first query object (one with filters, sorts or a limit)', () => {
    expect(
      parseQuestionAnswer('{"note":"x"} then {"filters":[{"field":"a}","op":"==","value":"{b}"}]}', 'builder')?.filters,
    ).toEqual([{ field: 'a}', op: 'eq', type: 'string', value: '{b}' }])
  })

  it('returns null when it is not a query: a sentence with the reason, no conditions, a date object, a list of mixed types, an unknown operator', () => {
    expect(parseQuestionAnswer('Dates can’t be used in this query.', 'builder')).toBeNull()
    expect(parseQuestionAnswer('{"filters":[],"sorts":[]}', 'builder')).toBeNull()
    expect(
      parseQuestionAnswer('{"filters":[{"field":"at","op":">","value":{"$date":"2026-01-01"}}]}', 'builder'),
    ).toBeNull()
    expect(parseQuestionAnswer('{"filters":[{"field":"a","op":"in","value":[1,"2"]}]}', 'builder')).toBeNull()
    expect(parseQuestionAnswer('{"filters":[{"field":"a","op":"like","value":"x"}]}', 'builder')).toBeNull()
  })
})

describe('the code block of Gemini: blockText', () => {
  it('<br> is a line break and &nbsp; a space: line by line, as in a paragraph', () => {
    const response = document.createElement('div')
    response.innerHTML =
      '<p>Here:</p><fire-code-block><div class="fire-code-block">{<br>&nbsp;&nbsp;"limit":&nbsp;5<br>}</div></fire-code-block>'

    expect(blockText(response)).toBe('Here:\n{\n  "limit": 5\n}')
    // A query with only a limit is a query too (in the query builder and editor; for the panel `blockOf` blocks it).
    expect(parseQuestionAnswer(blockText(response), 'builder')).toEqual({ filters: [], sorts: [], limit: 5 })
  })
})

describe('the current filter of the query builder: query in the URL', () => {
  const filters: CompleteFilter[] = [
    {
      field: 'status',
      op: 'in',
      values: [
        { type: 'string', value: 'a,b' },
        { type: 'string', value: '100%' },
      ],
    },
    { field: 'price', op: 'gte', values: [{ type: 'number', raw: '10.5' }] },
    { field: 'gone', op: 'eq', values: [{ type: 'null' }] },
  ]
  const base = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data?view=query-view'

  it('the reverse of builderQueryString: reads back the URL as it was written to the console (also with % escaped once more)', () => {
    const query = builderQueryString(filters, [{ field: 'price', direction: 'desc' }], '20', isListOp) ?? ''
    const url = builderUrlWith(new URL(`${base}&scopeType=collection&scopeName=%2Forders`), query)

    expect(url).not.toBeNull()
    expect(builderCurrentFilter(url as URL)).toEqual({
      filters: [
        { field: 'status', op: 'in', type: 'string', value: '"a,b", "100%"' },
        { field: 'price', op: 'gte', type: 'number', value: '10.5' },
        { field: 'gone', op: 'eq', type: 'null', value: '' },
      ],
      sorts: [{ field: 'price', direction: 'desc' }],
      limit: 20,
    })
  })

  it('leaves out a limit of 100, and there is none without a scope or with only a limit', () => {
    const query = builderQueryString([], [{ field: 'name', direction: 'asc' }], '100', isListOp) ?? ''

    expect(quickShapeOfBuilderText(query)).toEqual({ filters: [], sorts: [{ field: 'name', direction: 'asc' }] })
    expect(builderCurrentFilter(new URL(`${base}&query=${encodeURIComponent(query)}`))).toBeNull()
    expect(quickShapeOfBuilderText('1|LIM|2/20')).toBeNull()
  })

  it('there is none for what a quick query cannot hold: counting, document ID and time values, a wrong number of clauses', () => {
    expect(quickShapeOfBuilderText('2|COU|ORD|4/name|ASC')).toBeNull()
    expect(quickShapeOfBuilderText('1|WH|1|8/__name__|EQ|KEY|9/orders/a1')).toBeNull()
    expect(quickShapeOfBuilderText('1|WH|1|2/at|GT|TS|10/1700000000')).toBeNull()
    expect(quickShapeOfBuilderText('2|ORD|4/name|ASC')).toBeNull()
  })

  it('quickFilterOf: a list has one type, and a single-value operator has one value', () => {
    expect(
      quickFilterOf('a', 'in', [
        { type: 'number', text: '1' },
        { type: 'string', text: '1' },
      ]),
    ).toBeNull()
    expect(
      quickFilterOf('a', 'eq', [
        { type: 'number', text: '1' },
        { type: 'number', text: '2' },
      ]),
    ).toBeNull()
    expect(quickFilterOf('a', 'in', [{ type: 'null', text: '' }])).toEqual({
      field: 'a',
      op: 'in',
      type: 'null',
      value: 'null',
    })
  })
})

describe('the current filter of the editor: only when the text is exactly what we inserted', () => {
  const where = (match: 'all' | 'any', filters: CompleteFilter[]) => ({ kind: 'where' as const, match, filters })
  const query = (stages: CompleteQuery['stages'], kind: 'collection' | 'collection_group' = 'collection') =>
    ({ source: { kind, path: 'orders' }, stages }) as CompleteQuery

  it('a query of the editor builder with at most one each of conditions (AND), sort and limit', () => {
    expect(
      currentFilterOfComplete(
        query([
          where('all', [
            { field: 'status', op: 'eq', values: [{ type: 'string', value: 'paid' }] },
            { field: 'vip', op: 'eq', values: [{ type: 'boolean', value: true }] },
          ]),
          { kind: 'sort', orderings: [{ field: 'createdAt', direction: 'desc' }] },
          { kind: 'limit', count: 100 },
        ]),
      ),
    ).toEqual({
      filters: [
        { field: 'status', op: 'eq', type: 'string', value: 'paid' },
        { field: 'vip', op: 'eq', type: 'boolean', value: 'true' },
      ],
      sorts: [{ field: 'createdAt', direction: 'desc' }],
    })
    expect(
      currentFilterOfComplete(
        query([where('any', [{ field: 'a', op: 'gt', values: [{ type: 'number', raw: '1' }] }])]),
      ),
    ).toEqual({ filters: [{ field: 'a', op: 'gt', type: 'number', value: '1' }], sorts: [] })
  })

  it('what it cannot hold: two joined by OR, two cards of the same kind, another card, a collection group, a time value, an operator that quick queries do not have', () => {
    const a = { field: 'a', op: 'eq' as const, values: [{ type: 'number' as const, raw: '1' }] }

    expect(currentFilterOfComplete(query([where('any', [a, a])]))).toBeNull()
    expect(currentFilterOfComplete(query([where('all', [a]), where('all', [a])]))).toBeNull()
    expect(currentFilterOfComplete(query([where('all', [a]), { kind: 'select', fields: ['a'] }]))).toBeNull()
    expect(currentFilterOfComplete(query([where('all', [a])], 'collection_group'))).toBeNull()
    expect(
      currentFilterOfComplete(
        query([
          where('all', [{ field: 'at', op: 'gt', values: [{ type: 'timestamp', iso: '2026-01-01T00:00:00Z' }] }]),
        ]),
      ),
    ).toBeNull()
    expect(currentFilterOfComplete(query([where('all', [{ field: 'a', op: 'exists', values: [] }])]))).toBeNull()
  })

  it('gives that shape when the text equals what was inserted (whitespace at the end of a line is ignored), and none after an edit, for another collection or dialect, or after inserting text it cannot hold', () => {
    const filter = { filters: [], sorts: [{ field: 'name', direction: 'asc' as const }] }

    rememberEditorWrite('projects/demo/databases/(default)', {
      text: 'db.pipeline()\n  .collection("orders")\n  .sort(field("name").ascending())',
      filter,
      collection: '/orders/',
      dialect: 'native',
    })

    mocks.readEditorText.mockReturnValue({
      ok: true,
      text: 'db.pipeline()  \n  .collection("orders")\n  .sort(field("name").ascending())\n',
    })
    expect(editorCurrentFilter('projects/demo/databases/(default)', 'orders', 'native')).toEqual(filter)
    expect(editorCurrentFilter('projects/demo/databases/(default)', 'users', 'native')).toBeNull()
    expect(editorCurrentFilter('projects/demo/databases/(default)', 'orders', 'mongo')).toBeNull()
    expect(editorCurrentFilter('projects/demo/databases/other', 'orders', 'native')).toBeNull()

    mocks.readEditorText.mockReturnValue({ ok: true, text: 'db.pipeline().collection("orders")' })
    expect(editorCurrentFilter('projects/demo/databases/(default)', 'orders', 'native')).toBeNull()

    rememberEditorWrite('projects/demo/databases/(default)', {
      text: 'db.pipeline().collection("orders")',
      filter: null,
      collection: 'orders',
      dialect: 'native',
    })
    expect(editorCurrentFilter('projects/demo/databases/(default)', 'orders', 'native')).toBeNull()
  })
})

describe('the current filter of the panel card: readPanelFilter', () => {
  /**
   * The shape measured on 2026-12-11: the chosen field pill, the value rows, and the query text at the bottom of the
   * card (the first element is `.collection(…)`).
   */
  function fakeCard(field: string | null, rows: ({ input: string } | { select: string })[], clauses: string[]) {
    const card = document.createElement('fire-card')
    const chip = field === null ? '' : `<div class="selected-field-name"><span class="content"> ${field} </span></div>`
    const values = rows
      .map((row) =>
        'input' in row
          ? `<div class="filter-value-input-wrapper"><div class="value-input"><input></div></div>`
          : `<div class="filter-value-input-wrapper"><div class="value-input"><mat-select>${row.select}</mat-select></div></div>`,
      )
      .join('')
    const codes = ['.collection("fx_basic")', ...clauses]
      .map((code, i) => (i === 0 ? `<code>${code}</code>` : `<code class="clause">${code}</code>`))
      .join('')

    card.innerHTML = `${chip}${values}<div class="query-reflector">${codes}</div>`
    Array.from(card.querySelectorAll('input')).forEach((input, i) => {
      const row = rows.filter((r) => 'input' in r)[i]
      input.value = row !== undefined && 'input' in row ? row.input : ''
    })
    document.body.append(card)

    return card
  }

  it('a condition and a sort: a number appears without quotes in the query text', () => {
    const card = fakeCard('price', [{ input: '1000' }], ['.where("price", ">", 1000)', '.orderBy("price", "desc")'])

    expect(readPanelFilter(card)).toEqual({
      filters: [{ field: 'price', op: 'gt', type: 'number', value: '1000' }],
      sorts: [{ field: 'price', direction: 'desc' }],
    })
  })

  it('a string that the query text does not escape: the value is the text of the field, and the quotes tell the type (also for a string that looks like a number)', () => {
    const list = fakeCard('name', [{ input: 'a"b\\c' }, { input: 'c,d' }], ['.where("name", "in", ["a"b\\c", "c,d"])'])

    expect(readPanelFilter(list)).toEqual({
      filters: [{ field: 'name', op: 'in', type: 'string', value: '"a\\"b\\\\c", "c,d"' }],
      sorts: [],
    })

    const code = fakeCard('code', [{ input: '1000' }], ['.where("code", "==", "1000")'])

    expect(readPanelFilter(code)?.filters).toEqual([{ field: 'code', op: 'eq', type: 'string', value: '1000' }])
  })

  it('a boolean value is the text of the select, and a field alone means ascending order on that field', () => {
    const flag = fakeCard('active', [{ select: ' true ' }], ['.where("active", "!=", true)'])

    expect(readPanelFilter(flag)?.filters).toEqual([{ field: 'active', op: 'ne', type: 'boolean', value: 'true' }])

    const fieldOnly = fakeCard('price', [], ['.orderBy("price", "asc")'])

    expect(readPanelFilter(fieldOnly)).toEqual({ filters: [], sorts: [{ field: 'price', direction: 'asc' }] })
  })

  it('there is none without a field, when the text does not match the fields, or with an unknown clause', () => {
    expect(readPanelFilter(fakeCard(null, [], []))).toBeNull()
    expect(readPanelFilter(fakeCard('price', [], []))).toBeNull()
    expect(readPanelFilter(fakeCard('price', [{ input: '5' }], ['.where("qty", ">", 5)']))).toBeNull()
    expect(readPanelFilter(fakeCard('name', [{ input: 'x' }], ['.where("name", "==", "y")']))).toBeNull()
    expect(readPanelFilter(fakeCard('price', [], ['.limit(5)']))).toBeNull()
  })
})

describe('the one question: questionStore', () => {
  function request(overrides: Partial<QuestionRequest> = {}): QuestionRequest & {
    run: ReturnType<typeof vi.fn>
    reopen: ReturnType<typeof vi.fn>
  } {
    return {
      place: 'builder',
      surface: 'builder',
      screen: 'firestore',
      prompt: 'PROMPT',
      run: vi.fn(async (): Promise<QuickRunResult | 'gone'> => ({ ok: true })),
      reopen: vi.fn(),
      ...overrides,
    } as never
  }

  async function asked() {
    await vi.waitFor(() => expect(mocks.askConsoleGemini).toHaveBeenCalled())

    const call = mocks.askConsoleGemini.mock.calls.at(-1)

    if (call === undefined) {
      throw new Error('Gemini was not asked')
    }

    return { prompt: call[0], options: call[1] }
  }

  const ANSWER = '{"filters":[{"field":"price","op":">","value":10}]}'

  it('once the answer holds a query (even before it is finished), closes Gemini and runs it in that place, and empties the field when it has run', async () => {
    setQuestionText('pricey')
    const req = request()

    askQuestion(req)

    expect(readQuestion().status).toBe('asking')

    const { prompt, options } = await asked()

    expect(prompt).toBe('PROMPT')
    expect(options.autoSend).toBe(true)

    setQuestionText('ignored while asking')
    expect(readQuestion().text).toBe('pricey')

    options.onPhase({ phase: 'setup' })
    expect(readQuestion().wait).toBe('setup')

    options.onPhase({ phase: 'answering', text: `Sure: ${ANSWER}` })

    await vi.waitFor(() => expect(readQuestion().status).toBe('idle'))
    expect(options.signal.aborted).toBe(true)
    expect(mocks.closeGeminiPanel).toHaveBeenCalledTimes(1)
    expect(req.run).toHaveBeenCalledWith({
      filters: [{ field: 'price', op: 'gt', type: 'number', value: '10' }],
      sorts: [],
    })
    expect(readQuestion().text).toBe('')
    expect(req.reopen).not.toHaveBeenCalled()
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('quick_query_gemini', {
      screen: 'firestore',
      outcome: 'run',
      auto_send: true,
    })
  })

  it('when the answer is not a query, leaves Gemini open (the reason is there), reopens the place and says so below the field', async () => {
    setQuestionText('today only')
    const req = request()

    askQuestion(req)
    ;(await asked()).options.onPhase({ phase: 'answered', text: 'Dates can’t be used.' })

    expect(readQuestion()).toMatchObject({
      status: 'failed',
      failure: { kind: 'no_query' },
      text: 'today only',
      reopen: { serial: 1, place: 'builder' },
    })
    expect(req.reopen).toHaveBeenCalledTimes(1)
    expect(req.run).not.toHaveBeenCalled()
    expect(mocks.closeGeminiPanel).not.toHaveBeenCalled()
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('quick_query_gemini', {
      screen: 'firestore',
      outcome: 'failed',
      auto_send: true,
      failure_reason: 'no_query',
    })

    setQuestionText('today only!')
    expect(readQuestion()).toMatchObject({ status: 'idle', failure: null })
  })

  it('gives the reason when the query cannot run in that place: the panel takes only one field', async () => {
    const req = request({ place: 'panel', surface: 'panel', screen: 'firestore_panel' })

    askQuestion(req)
    ;(await asked()).options.onPhase({
      phase: 'answered',
      text: '{"filters":[{"field":"a","op":"==","value":1}],"sorts":[{"field":"b","direction":"asc"}]}',
    })

    await vi.waitFor(() => expect(readQuestion().status).toBe('failed'))
    expect(readQuestion().failure).toEqual({ kind: 'block', block: 'panel_many' })
    expect(readQuestion().reopen.place).toBe('panel')
    expect(mocks.closeGeminiPanel).not.toHaveBeenCalled()
    expect(req.run).not.toHaveBeenCalled()
  })

  it('gives the reason when it stops while being put into the console, and stops quietly when the user has left the screen', async () => {
    const stuck = request({ run: vi.fn(async () => ({ ok: false, reason: 'run_button' }) as QuickRunResult) })

    askQuestion(stuck)
    ;(await asked()).options.onPhase({ phase: 'answered', text: ANSWER })

    await vi.waitFor(() => expect(readQuestion().status).toBe('failed'))
    expect(readQuestion().failure).toEqual({ kind: 'run', reason: 'run_button' })

    mocks.askConsoleGemini.mockClear()
    const gone = request({ run: vi.fn(async () => 'gone' as const) })

    askQuestion(gone)
    ;(await asked()).options.onPhase({ phase: 'answered', text: ANSWER })

    await vi.waitFor(() => expect(readQuestion().status).toBe('idle'))
    expect(gone.reopen).not.toHaveBeenCalled()
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith('quick_query_gemini', {
      screen: 'firestore',
      outcome: 'cancelled',
      auto_send: true,
    })
  })

  it('stops quietly on ■ and when the Gemini panel is closed: the typed words stay, and an answer after that is ignored', async () => {
    setQuestionText('pricey')
    const stopped = request()

    askQuestion(stopped)
    const first = (await asked()).options

    stopQuestion()

    expect(first.signal.aborted).toBe(true)
    expect(readQuestion()).toMatchObject({ status: 'idle', text: 'pricey' })

    first.onPhase({ phase: 'answered', text: ANSWER })
    expect(stopped.run).not.toHaveBeenCalled()

    mocks.askConsoleGemini.mockClear()
    const closed = request()

    askQuestion(closed)
    ;(await asked()).options.onPhase({ phase: 'closed' })

    expect(readQuestion().status).toBe('idle')
    expect(closed.reopen).not.toHaveBeenCalled()
    expect(mocks.trackConsoleTool.mock.calls.map((call) => call[1].outcome)).toEqual(['cancelled', 'cancelled'])
  })

  it('says so when Gemini cannot be opened, and follows the setting for sending automatically', async () => {
    mocks.readGeminiOptions.mockResolvedValueOnce({ autoSend: false })
    const req = request()

    askQuestion(req)
    const { options } = await asked()

    expect(options.autoSend).toBe(false)

    options.onPhase({ phase: 'unavailable' })

    expect(readQuestion().failure).toEqual({ kind: 'gemini' })
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('quick_query_gemini', {
      screen: 'firestore',
      outcome: 'failed',
      auto_send: false,
      failure_reason: 'gemini',
    })
  })
})
