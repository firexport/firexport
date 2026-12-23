/** @vitest-environment happy-dom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChartInput } from '../entrypoints/app.content/firestore/chart/aggregate'
import { noteAskedBuilderQuery, resetAskedQueries } from '../entrypoints/app.content/firestore/chart/asked'
import {
  MAX_PROMPT_COLUMNS,
  applyChartOffer,
  askChartGemini,
  chartPrompt,
  readChartAnswer,
  readChartGemini,
  renewChartGemini,
  resetChartGemini,
  stopChartGemini,
  useChartGemini,
} from '../entrypoints/app.content/firestore/chart/gemini'
import { patchOfCandidate, recommendCharts } from '../entrypoints/app.content/firestore/chart/recommend'
import {
  readChartSource,
  resetShownChartSource,
  showChartSource,
} from '../entrypoints/app.content/firestore/chart/source'
import type { ChartModel, ChartSource } from '../entrypoints/app.content/firestore/chart/source'
import { AGGS, CHART_TYPES, STACK_MODES, TIME_UNITS } from '../entrypoints/app.content/firestore/chart/spec'
import type { AiLayer, SpecPatch } from '../entrypoints/app.content/firestore/chart/spec'
import {
  patchChartUser,
  readChartScope,
  resetChartState,
  resetChartUser,
  setChartAi,
  setChartView,
  toggleChartSeries,
} from '../entrypoints/app.content/firestore/chart/state'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { noteQueryRun, resetQueryRun } from '../entrypoints/app.content/firestore/queryRun'
import type { GeminiAskPhase } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import { MESSAGES } from '../utils/i18n/messages'
import { en } from '../utils/i18n/messages/en'
import { ko } from '../utils/i18n/messages/ko'
import { at, chartInput, chartRow, inputOf, ref, wire } from './helpers/chartRows'

// **This is a regression test.** The Gemini suggestion for charts (2026-12-15, firestore/chart/gemini.ts). What it
// protects:
//  - The question has **no field values, no filter values and no rows**. It has only the collection ID, the skeleton of
//    the query (fields with operators, ordering, limit; for the query editor the names of the stages), the row count,
//    the column profiles (name, type, semantic type, number of values, number of distinct values, share of empty
//    values, up to 40), the rule candidates and the shape of the answer. The only place where a value can appear is the
//    one request line from "Query in plain words".
//  - Columns with a backtick, vertical bar or line break in their name are not included, nor are candidates that use
//    such a column, nor such collection IDs and query fragments.
//  - The answer is the first JSON in the text: `spec` if it has one, otherwise the rule candidate of `candidateId`. The
//    checks go format → columns (does the column exist, is a value a number) → guardrails. The reason is folded into
//    one line and cut at 200 characters.
//  - If everything passes, it becomes the Gemini layer of that scope. If a guardrail stops it, or the user changed the
//    settings while waiting, nothing is changed and it stays as a chip (clicking applies it).
//  - If the format or column check fails, it is asked again just once, and only with automatic sending. Otherwise there
//    is a failure line, and the user can ask again.
//  - If the user closes the panel, it stops (the rule chart stays). If Gemini cannot be used, there is a line for that
//    (not set up, no permission) or a failure. If the result has changed in the meantime, the answer is discarded.
//  - A tab asks one question at a time: a new one stops the earlier one. `stopChartGemini` · `renewChartGemini` (when a
//    new result appears, it clears the question and failure line of the earlier result, and moves the chip to the new
//    run if that still has all the columns).
//  - Analytics: one `result_chart_ai` of `console_tool` when each question ends. The question, answer, reason and field
//    names are not sent.
//
// **What this does not prove:** opening and closing the console's Gemini panel, writing into it and reading the answer
// (quickQuery/consoleGemini.ts, faked here; waiting to write until "Query in plain words" has finished asking is its
// job too), whether Gemini really answers in this shape, the line and chip on screen (ChartView.tsx), and when the gate
// calls `renewChartGemini` (gate.tsx). Which run the text of a request belongs to is covered by chart.asked.test.ts.

const mocks = vi.hoisted(() => ({
  askConsoleGemini: vi.fn(
    (
      _prompt: string,
      _options: { autoSend: boolean; signal: AbortSignal; onPhase: (phase: GeminiAskPhase) => void },
    ): void => {},
  ),
  closeGeminiPanel: vi.fn((): boolean => true),
  readGeminiOptions: vi.fn(async (): Promise<{ autoSend: boolean }> => ({ autoSend: true })),
  trackConsoleTool: vi.fn((_tool: string, _props?: { [key: string]: string | boolean | number }): void => {}),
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

const START_URL = location.href

/** Moves happy-dom's location. The text of a request is tied to the query of the current URL (asked.ts). */
function setUrl(href: string): void {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing — not happy-dom, or its API changed')
  }

  happyDOM.setURL(href)
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.askConsoleGemini.mockReset()
  mocks.closeGeminiPanel.mockReset().mockReturnValue(true)
  mocks.readGeminiOptions.mockReset().mockResolvedValue({ autoSend: true })
  mocks.trackConsoleTool.mockReset()
})

afterEach(() => {
  resetChartGemini()
  resetChartState()
  resetShownChartSource()
  resetAskedQueries()
  resetQueryRun()
  resetPipelineRuns()
  vi.clearAllMocks()
  document.body.replaceChildren()
  setUrl(START_URL)
})

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

const day = (date: number) => at(`2026-12-${String(date).padStart(2, '0')}T00:00:00Z`)

function modelOf(input: ChartInput, outline: ChartModel['outline'] = { collection: null, clauses: [] }): ChartModel {
  return { input, candidates: recommendCharts(input), outline }
}

/**
 * Twelve orders: a time, categories (three and eight), two numbers of different scale, a ratio, numbers with some
 * negatives, long text, an array.
 */
const orders = inputOf(
  Array.from({ length: 12 }, (_, index) => ({
    createdAt: day(1 + index),
    status: ['paid', 'open', 'void'][index % 3],
    city: `city${index % 8}`,
    amount: 1000 + index * 100,
    qty: 1 + (index % 4),
    price: 0.5 + index / 100,
    delta: index % 2 === 0 ? -5 : 5,
    note: `${'x'.repeat(60)}${index}`,
    tags: ['a'],
  })),
)

const ORDERS = modelOf(orders, { collection: 'orders', clauses: ['where status EQ', 'limit 100'] })

/** Documents with recognizable text seeded into every value. None of that text may appear anywhere in the question. */
const SECRET_DOCS = Array.from({ length: 12 }, (_, index) =>
  chartRow(
    {
      createdAt: at(`2026-11-${String(index + 1).padStart(2, '0')}T03:04:05Z`),
      status: index % 2 === 0 ? 'SECRET_VALUE_123' : 'SECRET_VALUE_456',
      amount: 987654321 + index,
      price: 0.4321 + index,
      note: `SECRET_NOTE_${index}_${'x'.repeat(60)}`,
      tags: ['SECRET_TAG'],
      owner: ref(`users/SECRET_USER_${index % 3}`),
      meta: { inner: `SECRET_INNER_${index % 2}` },
      flag: index % 3 === 0,
      place: wire({ geoPointValue: { latitude: 37.123456, longitude: 127.654321 } }),
      blob: wire({ bytesValue: 'U0VDUkVUX0JZVEVT' }),
      late: index < 6 ? null : 'SECRET_LATE',
    },
    {
      name: `projects/demo-project/databases/(default)/documents/orders/SECRET_DOC_${index}`,
      createTime: `2026-10-0${(index % 9) + 1}T00:00:00.123456Z`,
      updateTime: `2026-10-1${index % 9}T00:00:00.654321Z`,
    },
  ),
)

/**
 * The text left by the values above (and by the condition values of the query below): strings, numbers, times,
 * coordinates, bytes, document IDs.
 */
const SECRETS = ['SECRET', '98765', '4321', '37.12', '127.65', '2026-', '03:04:05', 'U0VDUkVU', '123456', '654321']

function expectNoValues(prompt: string, label = ''): void {
  for (const secret of SECRETS) {
    expect(prompt, `${label} ${secret}`).not.toContain(secret)
  }
}

/** The column lines of the question: `- name | type | meaning | values | distinct | empty`. */
const columnLines = (prompt: string) =>
  prompt.split('\n').filter((line) => /^- .+ \| .+ \| .+ \| \d+ \| \d+ \| \d+%$/.test(line))

/** The candidate lines of the question: `- id: type, x=…, y=…`. */
const candidateLines = (prompt: string) => prompt.split('\n').filter((line) => /^- [a-z0-9-]+: [a-z]+, /.test(line))

const SHAPE = [
  '{',
  '  "candidateId": "<id or null>",',
  '  "spec": {',
  '    "type": "bar | line | area | donut | scatter | kpi | histogram",',
  '    "x": {"column": "<name>", "timeUnit": "auto | hour | day | week | month | quarter | year"},',
  '    "y": [{"column": "<name or null for row count>", "agg": "none | sum | avg | count | count_distinct | min | max"}],',
  '    "series": {"column": "<name>"} or null,',
  '    "stack": "none | stacked | percent"',
  '  },',
  '  "rationale": "<one sentence>"',
  '}',
]

// ---------------------------------------------------------------------------
// Question
// ---------------------------------------------------------------------------

describe('chartPrompt', () => {
  it('writes the collection, the query outline, the row count, the column profiles, the rule charts and the answer shape', () => {
    const words = en.resultChart.prompt

    expect(chartPrompt(en, ORDERS).split('\n')).toEqual([
      words.intro,
      words.collection('orders'),
      words.query('where status EQ, limit 100'),
      words.rows(12),
      '',
      words.columns,
      '- amount | number | measure | 12 | 12 | 0%',
      '- city | string | category | 12 | 8 | 0%',
      '- createdAt | time | time | 12 | 12 | 0%',
      '- delta | number | measure | 12 | 2 | 0%',
      '- note | string | text | 12 | 12 | 0%',
      '- price | number | ratio | 12 | 12 | 0%',
      '- qty | number | measure | 12 | 4 | 0%',
      '- status | string | code | 12 | 3 | 0%',
      '',
      words.candidates,
      '- line: line, x=createdAt, y=none(amount), series=status',
      '- area-stacked: area, x=createdAt, y=none(amount), series=status, stack=stacked',
      '- bar-stacked: bar, x=createdAt, y=none(amount), series=status, stack=stacked',
      '',
      words.shape,
      ...SHAPE,
      `- ${words.useColumns}`,
      `- ${words.pick}`,
      `- ${words.rationale}`,
    ])
  })

  it('offers in the shape every word the reader takes', () => {
    const shape = SHAPE.join('\n')

    expect(shape).toContain(`"type": "${CHART_TYPES.join(' | ')}"`)
    expect(shape).toContain(`"timeUnit": "auto | ${TIME_UNITS.join(' | ')}"`)
    expect(shape).toContain(`"agg": "${AGGS.join(' | ')}"`)
    expect(shape).toContain(`"stack": "${STACK_MODES.join(' | ')}"`)
  })

  it('writes the sentences in the language of the reader — names, numbers and the JSON stay as they are', () => {
    const korean = chartPrompt(ko, ORDERS).split('\n')
    const english = chartPrompt(en, ORDERS).split('\n')

    expect(korean[0]).toBe(ko.resultChart.prompt.intro)
    expect(korean[0]).not.toBe(english[0])
    expect(korean).toHaveLength(english.length)
    expect(columnLines(korean.join('\n'))).toEqual(columnLines(english.join('\n')))
    expect(candidateLines(korean.join('\n'))).toEqual(candidateLines(english.join('\n')))
    expect(korean.join('\n')).toContain(SHAPE.join('\n'))
  })

  describe('never the values', () => {
    const secret = modelOf(chartInput(SECRET_DOCS), {
      collection: 'orders',
      clauses: ['where status EQ', 'orderBy createdAt desc', 'limit 100'],
    })

    it('carries no field value, document ID or timestamp — in any language', () => {
      for (const messages of Object.values(MESSAGES)) {
        expectNoValues(chartPrompt(messages, secret), messages.intl)
      }
    })

    it('lists the fields by name with their counts only', () => {
      expect(columnLines(chartPrompt(en, secret))).toEqual([
        '- __name__ | reference | identifier | 12 | 12 | 0%',
        '- amount | number | measure | 12 | 12 | 0%',
        '- createdAt | time | time | 12 | 12 | 0%',
        '- flag | boolean | category | 12 | 2 | 0%',
        '- late | string | category | 6 | 1 | 50%',
        '- meta.inner | string | category | 12 | 2 | 0%',
        '- note | string | text | 12 | 12 | 0%',
        '- owner | reference | identifier | 12 | 3 | 0%',
        '- price | number | ratio | 12 | 12 | 0%',
        '- status | string | code | 12 | 2 | 0%',
        '- __create_time__ | time | time | 12 | 9 | 0%',
        '- __update_time__ | time | time | 12 | 9 | 0%',
      ])
    })

    it('leaves out the fields the chart cannot use (arrays, coordinates, bytes)', () => {
      const prompt = chartPrompt(en, secret)

      for (const field of ['tags', 'place', 'blob']) {
        expect(secret.input.profile.byKey.get(field)?.kind, field).toBe('unused')
        expect(prompt, field).not.toContain(field)
      }
    })

    it('is the same question for the same shape with other values', () => {
      const shaped = (word: string, base: number) =>
        modelOf(
          inputOf(
            Array.from({ length: 8 }, (_, index) => ({
              createdAt: at(`20${base}-03-${String(index + 1).padStart(2, '0')}T00:00:00Z`),
              status: `${word}_${index % 2}`,
              amount: base * 1000 + index,
            })),
          ),
          { collection: 'orders', clauses: ['limit 8'] },
        )

      expect(chartPrompt(en, shaped('ALPHA', 21))).toBe(chartPrompt(en, shaped('OMEGA', 25)))
    })

    it('does not grow with the rows — only the counts change', () => {
      const rowsOf = (count: number) =>
        modelOf(
          inputOf(
            Array.from({ length: count }, (_, index) => ({
              createdAt: at(`2026-03-01T00:00:${String(index % 60).padStart(2, '0')}Z`),
              status: `s${index % 2}`,
              amount: index,
            })),
          ),
        )
      const few = chartPrompt(en, rowsOf(12)).split('\n')
      const many = chartPrompt(en, rowsOf(600)).split('\n')

      expect(many).toHaveLength(few.length)
      expect(many).toContain(en.resultChart.prompt.rows(600))
      expect(many.join('\n').length - few.join('\n').length).toBeLessThan(40)
    })

    it('carries no filter value of a query builder run — the fields and operators only', () => {
      const lp = (text: string) => `${text.length}/${text}`
      const url = builderUrl(
        [
          '5',
          ...['LIM', lp('100')],
          ...['WH', '1', lp('status'), 'EQ', 'STR', lp('SECRET_FILTER_VALUE')],
          ...['WH', '1', lp('amount'), 'GT', 'NUM', lp('98765')],
          ...['WH', '1', lp('city'), 'IN', 'ARR', '2', 'STR', lp('SECRET_CITY_A'), 'STR', lp('SECRET_CITY_B')],
          ...['ORD', lp('createdAt'), 'DESC'],
        ].join('|'),
      )

      noteQueryRun(
        SECRET_DOCS.map((row) => ({
          document: { name: row.name, fields: row.fields, createTime: row.createTime, updateTime: row.updateTime },
        })),
        url,
      )

      const model = readChartSource('query-builder', url)?.model()

      if (model === undefined) {
        throw new Error('the run was not read')
      }

      const prompt = chartPrompt(en, model)

      expect(model.outline).toEqual({
        collection: 'orders',
        clauses: ['limit 100', 'where status EQ', 'where amount GT', 'where city IN', 'orderBy createdAt desc'],
      })
      expect(prompt.split('\n').slice(1, 4)).toEqual([
        'Collection: orders',
        'Query: limit 100, where status EQ, where amount GT, where city IN, orderBy createdAt desc',
        'Rows: 12',
      ])
      expect(columnLines(prompt)).toHaveLength(12)
      expectNoValues(prompt)
    })

    it('carries the stage names of an editor run only — no argument', () => {
      const source = runEditor(
        [
          { name: 'collection', args: [{ referenceValue: '/SECRET_COLLECTION' }] },
          {
            name: 'where',
            args: [
              {
                functionValue: {
                  name: 'equal',
                  args: [{ fieldReferenceValue: 'SECRET_FIELD' }, { stringValue: 'SECRET_FILTER_VALUE' }],
                },
              },
            ],
          },
          { name: 'sort', args: [{ mapValue: { fields: { expression: { fieldReferenceValue: 'SECRET_SORT' } } } }] },
          { name: 'limit', args: [{ integerValue: '98765' }] },
        ],
        SECRET_DOCS.map((row) => ({
          name: row.name,
          fields: row.fields,
          createTime: row.createTime,
          updateTime: row.updateTime,
        })),
      )
      const model = source.model()
      const prompt = chartPrompt(en, model)

      expect(source.screen).toBe('firestore_editor')
      expect(model.outline).toEqual({ collection: null, clauses: ['collection', 'where', 'sort', 'limit'] })
      expect(prompt.split('\n').slice(1, 3)).toEqual(['Query: collection, where, sort, limit', 'Rows: 12'])
      expect(columnLines(prompt)).toHaveLength(12)
      expectNoValues(prompt)
    })

    it('carries no outline of a MongoDB-compatible run — its one stage is the whole text', () => {
      const source = runEditor(
        [{ name: 'iql', args: [{ stringValue: 'db.SECRET_COLLECTION.find({ status: "SECRET_FILTER_VALUE" })' }] }],
        SECRET_DOCS.map((row, index) => ({ fields: { _id: { stringValue: `SECRET_ID_${index}` }, ...row.fields } })),
      )
      const model = source.model()
      const prompt = chartPrompt(en, model)

      expect(source.screen).toBe('firestore_mongo')
      expect(model.outline).toEqual({ collection: null, clauses: [] })
      expect(prompt.split('\n')[1]).toBe('Rows: 12')
      expect(prompt).not.toContain('iql')
      expect(columnLines(prompt).length).toBeGreaterThan(5)
      expectNoValues(prompt)
    })

    it('carries the request of the plain-words box on one line — the only line that differs', () => {
      const without = chartPrompt(en, secret).split('\n')
      const withRequest = chartPrompt(en, secret, 'orders of SECRET_PERSON by day').split('\n')
      const line = en.resultChart.prompt.question('orders of SECRET_PERSON by day')

      expect(withRequest).toEqual([...without.slice(0, 3), line, ...without.slice(3)])
      expect(without.slice(0, 3).at(-1)).toBe(
        en.resultChart.prompt.query('where status EQ, orderBy createdAt desc, limit 100'),
      )
      expectNoValues(withRequest.filter((item) => item !== line).join('\n'))
    })
  })

  describe('columns', () => {
    it('writes the share of empty values as a whole percent', () => {
      const input = inputOf([{ a: 1, b: 1 }, { a: 2 }, { a: 3 }])

      expect(columnLines(chartPrompt(en, modelOf(input)))).toEqual([
        '- a | number | measure | 3 | 3 | 0%',
        '- b | number | measure | 1 | 1 | 67%',
      ])
    })

    it('lists at most MAX_PROMPT_COLUMNS columns — the first ones', () => {
      const fields: { [key: string]: number } = {}

      for (let index = 0; index < 60; index += 1) {
        fields[`f${String(index).padStart(2, '0')}`] = index
      }

      const input = inputOf([fields, fields, { ...fields, f00: 5 }])
      const lines = columnLines(chartPrompt(en, modelOf(input)))

      expect(MAX_PROMPT_COLUMNS).toBe(40)
      expect(input.profile.columns).toHaveLength(60)
      expect(lines).toHaveLength(40)
      expect(lines[0]).toBe('- f00 | number | measure | 3 | 2 | 0%')
      expect(lines.at(-1)).toBe('- f39 | number | measure | 3 | 1 | 0%')
    })

    it('counts the unused columns out before cutting', () => {
      const fields: { [key: string]: unknown } = {}

      for (let index = 0; index < 45; index += 1) {
        fields[`f${String(index).padStart(2, '0')}`] = index % 2 === 0 ? ['array'] : index
      }

      const lines = columnLines(chartPrompt(en, modelOf(inputOf([fields, fields]))))

      // 23 of the 45 are arrays. The remaining 22 are all included.
      expect(lines).toHaveLength(22)
      expect(lines.at(-1)).toMatch(/^- f43 \| /)
    })

    it('writes a result with nothing in it without breaking', () => {
      const prompt = chartPrompt(en, modelOf(inputOf([])))

      expect(prompt.split('\n').slice(0, 4)).toEqual([
        en.resultChart.prompt.intro,
        en.resultChart.prompt.rows(0),
        '',
        en.resultChart.prompt.columns,
      ])
      expect(columnLines(prompt)).toEqual([])
      expect(prompt).not.toMatch(/NaN|Infinity|undefined/)
    })
  })

  describe('the outline', () => {
    it('leaves out the collection line when the collection is not known', () => {
      const prompt = chartPrompt(en, modelOf(orders, { collection: null, clauses: ['limit 5'] }))

      expect(prompt.split('\n').slice(0, 3)).toEqual([
        en.resultChart.prompt.intro,
        en.resultChart.prompt.query('limit 5'),
        en.resultChart.prompt.rows(12),
      ])
    })

    it('leaves out the query line when there is no clause', () => {
      const prompt = chartPrompt(en, modelOf(orders, { collection: 'orders', clauses: [] }))

      expect(prompt.split('\n').slice(0, 3)).toEqual([
        en.resultChart.prompt.intro,
        en.resultChart.prompt.collection('orders'),
        en.resultChart.prompt.rows(12),
      ])
    })
  })

  describe('rule charts', () => {
    const linesOf = (input: ChartInput) => candidateLines(chartPrompt(en, modelOf(input)))

    it('writes the row count as count(*)', () => {
      expect(linesOf(inputOf([{ status: 'a' }, { status: 'b' }, { status: 'a' }, { status: 'c' }]))).toEqual([
        '- bar: bar, x=status, y=count(*)',
        '- donut: donut, x=status, y=count(*)',
      ])
    })

    it('joins several values with a plus, each with its aggregation', () => {
      expect(
        linesOf(
          inputOf([
            { city: 'a', revenue: 10, cost: 7 },
            { city: 'b', revenue: 20, cost: 9 },
            { city: 'c', revenue: 30, cost: 12 },
          ]),
        ),
      ).toEqual([
        '- bar: bar, x=city, y=none(cost)+none(revenue)',
        '- bar-2: bar, x=city, y=none(cost)',
        '- bar-3: bar, x=city, y=none(revenue)',
      ])
    })

    it('writes a chart without X without an x', () => {
      expect(linesOf(inputOf([{ total: 5, count: 3 }]))).toEqual([
        '- kpi: kpi, y=none(count)+none(total)',
        '- bar: bar, y=none(count)+none(total)',
      ])
    })

    it('leaves out the list and the instruction to pick from it when the rules found nothing', () => {
      const prompt = chartPrompt(en, modelOf(inputOf([])))

      expect(prompt).not.toContain(en.resultChart.prompt.candidates)
      expect(prompt).not.toContain(en.resultChart.prompt.pick)
      expect(prompt.split('\n').slice(-2)).toEqual([
        `- ${en.resultChart.prompt.useColumns}`,
        `- ${en.resultChart.prompt.rationale}`,
      ])
    })
  })

  describe('names that would break the question', () => {
    const rows = Array.from({ length: 6 }, (_, index) =>
      chartRow({
        'crea`ted': at(`2026-11-0${index + 1}T00:00:00Z`),
        'sta|tus': index % 2 === 0 ? 'a' : 'b',
        'new\nline': index,
        'carriage\rreturn': index,
        '  ': index,
        amount: index * 2 + 1,
        kind: index % 2 === 0 ? 'x' : 'y',
      }),
    )
    const broken = modelOf(chartInput(rows), {
      collection: 'or`ders',
      clauses: ['where sta|tus EQ', 'where amount GT', 'orderBy crea`ted desc', 'limit 5'],
    })

    it('leaves out a column with a backtick, a pipe, a line break or a blank name', () => {
      expect(broken.input.profile.columns.map((column) => column.key).sort()).toEqual(
        ['  ', 'amount', 'carriage\rreturn', 'crea`ted', 'kind', 'new\nline', 'sta|tus'].sort(),
      )
      expect(columnLines(chartPrompt(en, broken))).toEqual([
        '- amount | number | measure | 6 | 6 | 0%',
        '- kind | string | category | 6 | 2 | 0%',
      ])
    })

    it('leaves out the collection and the clauses with such a name — the rest of the outline stays', () => {
      expect(chartPrompt(en, broken).split('\n').slice(0, 3)).toEqual([
        en.resultChart.prompt.intro,
        en.resultChart.prompt.query('where amount GT, limit 5'),
        en.resultChart.prompt.rows(6),
      ])
    })

    it('leaves out a rule chart that uses such a column — as X, value or split', () => {
      // The rules choose a chart from those columns: the time axis is the column with a backtick.
      expect(broken.candidates.length).toBeGreaterThan(0)
      expect(broken.candidates.every((candidate) => candidate.spec.x?.column === 'crea`ted')).toBe(true)
      expect(candidateLines(chartPrompt(en, broken))).toEqual([])
      expect(chartPrompt(en, broken)).not.toContain(en.resultChart.prompt.candidates)
      expect(chartPrompt(en, broken)).not.toContain(en.resultChart.prompt.pick)

      const split = modelOf(
        inputOf(
          Array.from({ length: 6 }, (_, index) => ({
            createdAt: at(`2026-11-0${(index % 3) + 1}T00:00:00Z`),
            'sta|tus': index % 2 === 0 ? 'a' : 'b',
            amount: index + 1,
          })),
        ),
      )

      expect(split.candidates.some((candidate) => candidate.spec.series?.column === 'sta|tus')).toBe(true)
      expect(candidateLines(chartPrompt(en, split)).join('\n')).not.toContain('sta|tus')

      const value = modelOf(
        inputOf(Array.from({ length: 6 }, (_, index) => ({ city: `c${index}`, 'am`ount': index + 1 }))),
      )

      expect(value.candidates.some((candidate) => candidate.spec.y.some((item) => item.column === 'am`ount'))).toBe(
        true,
      )
      expect(candidateLines(chartPrompt(en, value))).toEqual([])
    })

    it('keeps the rule charts that use safe columns only', () => {
      const mixed = modelOf(
        inputOf(
          Array.from({ length: 6 }, (_, index) => ({ city: `c${index}`, revenue: index + 1, 'co|st': index + 2 })),
        ),
      )
      const lines = candidateLines(chartPrompt(en, mixed))

      expect(mixed.candidates.length).toBeGreaterThan(lines.length)
      expect(lines.length).toBeGreaterThan(0)
      expect(lines.join('\n')).not.toContain('co|st')
      expect(chartPrompt(en, mixed)).toContain(en.resultChart.prompt.pick)
    })

    it('has no backtick and no stray line in any language', () => {
      for (const messages of Object.values(MESSAGES)) {
        const prompt = chartPrompt(messages, broken)

        expect(prompt, messages.intl).not.toContain('`')
        expect(prompt, messages.intl).not.toContain('\r')
        expect(prompt.split('\n'), messages.intl).toHaveLength(chartPrompt(en, broken).split('\n').length)
        expect(chartPrompt(messages, ORDERS), messages.intl).not.toContain('`')
      }
    })
  })
})

// ---------------------------------------------------------------------------
// Answer
// ---------------------------------------------------------------------------

type Json = { [key: string]: unknown }

/**
 * Gemini's answer, exactly as the console renders it: a line of prose and the JSON of a code block (indented with
 * non-breaking spaces).
 */
function answerOf(object: Json, lead = 'Here is my pick.'): string {
  const json = JSON.stringify(object, null, 2).replace(/^ +/gm, (indent) => ' '.repeat(indent.length))

  return `${lead}\n${json}\n`
}

const specAnswer = (spec: unknown, rationale: unknown = 'Because.') => answerOf({ candidateId: null, spec, rationale })

const BAR_BY_STATUS = {
  type: 'bar',
  x: { column: 'status' },
  y: [{ column: 'amount', agg: 'sum' }],
  series: null,
  stack: 'none',
}

const BAR_PATCH: SpecPatch = {
  type: 'bar',
  'x.column': 'status',
  y: ['amount'],
  'y.agg': ['sum'],
  'series.column': null,
  stack: 'none',
}

const DONUT_BY_CITY = { type: 'donut', x: { column: 'city' }, y: [{ column: 'amount', agg: 'sum' }] }
const DONUT_PATCH: SpecPatch = { type: 'donut', 'x.column': 'city', y: ['amount'], 'y.agg': ['sum'] }

/** An answer that passes everything. */
const PASS = specAnswer(BAR_BY_STATUS, 'Compare totals by status.')
/** An answer stopped by a guardrail: a donut with eight slices. */
const GUARDED = specAnswer(DONUT_BY_CITY, 'Share by city.')
/** An answer that fails the format check. */
const BROKEN = specAnswer({ type: 'pie', x: { column: 'status' } }, 'A pie.')
/** An answer that fails the column check. */
const UNKNOWN = specAnswer({ type: 'bar', x: { column: 'nope' } }, 'By nope.')

describe('readChartAnswer', () => {
  const read = (text: string) => readChartAnswer(text, ORDERS)

  describe('finding the pick', () => {
    it('reads the spec of the JSON object in the answer', () => {
      expect(read(PASS)).toEqual({
        kind: 'ok',
        layer: { patch: BAR_PATCH, rationale: 'Compare totals by status.' },
        issues: [],
        isSameAsRule: false,
      })
    })

    it('reads a fenced block with plain spaces too', () => {
      const fenced = `Sure!\n\n\`\`\`json\n${JSON.stringify({ candidateId: null, spec: BAR_BY_STATUS, rationale: 'Fenced.' }, null, 2)}\n\`\`\`\nAnything else?`

      expect(read(fenced)).toMatchObject({ kind: 'ok', layer: { patch: BAR_PATCH, rationale: 'Fenced.' } })
    })

    it('takes a rule chart by its ID when there is no spec', () => {
      const [first, second] = ORDERS.candidates

      if (first === undefined || second === undefined) {
        throw new Error('two rule charts are needed')
      }

      expect(read(answerOf({ candidateId: first.id, spec: null, rationale: 'The trend.' }))).toEqual({
        kind: 'ok',
        layer: { patch: patchOfCandidate(first), rationale: 'The trend.' },
        issues: [],
        isSameAsRule: true,
      })
      expect(read(answerOf({ candidateId: second.id, rationale: 'Stacked.' }))).toEqual({
        kind: 'ok',
        layer: { patch: patchOfCandidate(second), rationale: 'Stacked.' },
        issues: [],
        isSameAsRule: false,
      })
    })

    it('takes the spec when both are there', () => {
      const answer = read(answerOf({ candidateId: ORDERS.candidates[0]?.id, spec: BAR_BY_STATUS, rationale: 'Both.' }))

      expect(answer).toMatchObject({ kind: 'ok', layer: { patch: BAR_PATCH }, isSameAsRule: false })
    })

    it('says when a spec is the rule chart', () => {
      const same = {
        type: 'line',
        x: { column: 'createdAt', timeUnit: 'auto' },
        y: [{ column: 'amount', agg: 'none' }],
        series: { column: 'status' },
        stack: 'none',
      }

      expect(read(specAnswer(same))).toMatchObject({ kind: 'ok', isSameAsRule: true })
      expect(read(specAnswer({ ...same, series: null }))).toMatchObject({ kind: 'ok', isSameAsRule: false })
      expect(read(specAnswer({ ...same, type: 'area' }))).toMatchObject({ kind: 'ok', isSameAsRule: false })
    })

    it('never says so when the rules found no chart', () => {
      const bare: ChartModel = { ...ORDERS, candidates: [] }

      expect(readChartAnswer(PASS, bare)).toMatchObject({ kind: 'ok', isSameAsRule: false })
    })

    it('skips JSON that is not a pick, and reads the first that is', () => {
      const text = [
        'I looked at {"rows": 12} first.',
        JSON.stringify({ spec: { type: 'kpi', y: [{ column: 'amount', agg: 'sum' }] }, rationale: 'One number.' }),
        JSON.stringify({ spec: BAR_BY_STATUS, rationale: 'Second thought.' }),
      ].join('\n')

      expect(read(text)).toMatchObject({
        kind: 'ok',
        layer: { patch: { type: 'kpi', y: ['amount'], 'y.agg': ['sum'] }, rationale: 'One number.' },
      })
    })

    it('does not take the shape of the question for an answer', () => {
      // Gemini repeated the frame of the question, which is not JSON (`or null`).
      expect(read(SHAPE.join('\n'))).toEqual({ kind: 'none' })
      expect(read(`${SHAPE.join('\n')}\n${PASS}`)).toMatchObject({ kind: 'ok', layer: { patch: BAR_PATCH } })
    })

    it('finds no pick in prose, in other JSON, or in JSON still being written', () => {
      expect(read('')).toEqual({ kind: 'none' })
      expect(read('I would use a bar chart by status.')).toEqual({ kind: 'none' })
      expect(read(answerOf({ filters: [], limit: 10 }))).toEqual({ kind: 'none' })
      expect(read('Here:\n{ "candidateId": null, "spec": { "type": "bar", "x": { "column": "sta')).toEqual({
        kind: 'none',
      })
    })

    it('takes every word the question offers', () => {
      const base = {
        type: 'line',
        x: { column: 'createdAt', timeUnit: 'auto' },
        y: [{ column: 'amount', agg: 'sum' }],
        series: { column: 'status' },
        stack: 'none',
      }
      const variants = [
        ...CHART_TYPES.map((type) => ({ ...base, type })),
        ...['auto', ...TIME_UNITS].map((timeUnit) => ({ ...base, x: { column: 'createdAt', timeUnit } })),
        ...AGGS.map((agg) => ({ ...base, y: [{ column: 'amount', agg }] })),
        ...STACK_MODES.map((stack) => ({ ...base, stack })),
        { ...base, series: null },
        { ...base, y: [{ column: null, agg: 'count' }] },
      ]

      for (const spec of variants) {
        expect(read(specAnswer(spec)).kind, JSON.stringify(spec)).toBe('ok')
      }
    })
  })

  describe('the format check', () => {
    it.each([
      ['no type', { x: { column: 'status' } }, ['type']],
      ['an unknown type', { type: 'pie', x: { column: 'status' } }, ['type']],
      ['a spec that is not an object', 'bar', ['spec is not an object']],
      ['a spec that is a list', [BAR_BY_STATUS], ['spec is not an object']],
      ['an X without a column', { type: 'bar', x: {} }, ['x.column']],
      ['an unknown time unit', { type: 'line', x: { column: 'createdAt', timeUnit: 'decade' } }, ['x.timeUnit']],
      ['no value', { type: 'bar', x: { column: 'status' }, y: [] }, ['y']],
      ['an unknown aggregation', { type: 'bar', y: [{ column: 'amount', agg: 'median' }] }, ['y']],
      ['a split without a column', { type: 'bar', series: {} }, ['series.column']],
      ['an unknown stacking', { type: 'bar', stack: 'overlay' }, ['stack']],
      [
        'several at once',
        { type: 'pie', x: { column: '' }, y: [{ column: 'amount', agg: 'median' }], stack: 'overlay' },
        ['type', 'x.column', 'y', 'stack'],
      ],
    ])('refuses %s', (_name, spec, errors) => {
      expect(read(specAnswer(spec))).toEqual({ kind: 'invalid', errors })
    })

    it('refuses an answer with neither a spec nor a known rule chart', () => {
      expect(read(answerOf({ candidateId: 'no-such-chart', spec: null, rationale: 'x' }))).toEqual({
        kind: 'invalid',
        errors: ['no spec'],
      })
      expect(read(answerOf({ candidateId: null, spec: null }))).toEqual({ kind: 'invalid', errors: ['no spec'] })
      expect(read(answerOf({ candidateId: 7 }))).toEqual({ kind: 'invalid', errors: ['no spec'] })
    })

    it('comes before the column check', () => {
      expect(read(specAnswer({ type: 'pie', x: { column: 'nope' } }))).toEqual({ kind: 'invalid', errors: ['type'] })
    })
  })

  describe('the column check', () => {
    it('refuses a column that is not in the result', () => {
      expect(read(UNKNOWN)).toEqual({ kind: 'invalid', errors: ['unknown column: nope'] })
      expect(
        read(
          specAnswer({
            type: 'bar',
            x: { column: 'status' },
            y: [{ column: 'ghost', agg: 'sum' }],
            series: { column: 'phantom' },
          }),
        ),
      ).toEqual({ kind: 'invalid', errors: ['unknown column: ghost', 'unknown column: phantom'] })
    })

    it('refuses a column the chart cannot use', () => {
      expect(read(specAnswer({ type: 'bar', x: { column: 'tags' } }))).toEqual({
        kind: 'invalid',
        errors: ['unknown column: tags'],
      })
    })

    it('refuses a value column that is not a number', () => {
      expect(read(specAnswer({ type: 'bar', x: { column: 'city' }, y: [{ column: 'status', agg: 'sum' }] }))).toEqual({
        kind: 'invalid',
        errors: ['not a number: status'],
      })
      expect(
        read(specAnswer({ type: 'line', x: { column: 'createdAt' }, y: [{ column: 'createdAt', agg: 'max' }] })),
      ).toEqual({ kind: 'invalid', errors: ['not a number: createdAt'] })
    })

    it('lets anything be counted', () => {
      for (const agg of ['count', 'count_distinct']) {
        expect(
          read(specAnswer({ type: 'bar', x: { column: 'city' }, y: [{ column: 'status', agg }] })),
          agg,
        ).toMatchObject({ kind: 'ok', layer: { patch: { y: ['status'], 'y.agg': [agg] } }, issues: [] })
      }

      expect(
        read(specAnswer({ type: 'bar', x: { column: 'city' }, y: [{ column: null, agg: 'count' }] })),
      ).toMatchObject({ kind: 'ok', layer: { patch: { y: [null], 'y.agg': ['count'] } } })
    })

    it('comes before the guardrails', () => {
      // A donut with eight slices (a guardrail), but its value column does not exist. It is not kept as a chip either.
      expect(read(specAnswer({ ...DONUT_BY_CITY, y: [{ column: 'ghost', agg: 'sum' }] }))).toEqual({
        kind: 'invalid',
        errors: ['unknown column: ghost'],
      })
    })

    it('checks the rule chart picked by ID too', () => {
      const [first] = ORDERS.candidates

      if (first === undefined) {
        throw new Error('a rule chart is needed')
      }

      // The column the candidate points to is not in the profile (this cannot happen, but the check goes the same way).
      const stale: ChartModel = {
        ...ORDERS,
        candidates: [{ ...first, spec: { ...first.spec, x: { column: 'gone' } } }],
      }

      expect(readChartAnswer(answerOf({ candidateId: first.id }), stale)).toEqual({
        kind: 'invalid',
        errors: ['unknown column: gone'],
      })
    })
  })

  describe('the guardrails', () => {
    it.each([
      ['a donut with more slices than it can show', DONUT_BY_CITY, ['donut_slices']],
      [
        'a donut asked to show too many slices',
        { type: 'donut', x: { column: 'status' }, y: [{ column: 'amount', agg: 'sum' }], limit: { topN: 9 } },
        ['donut_slices'],
      ],
      [
        'a donut over values with negatives',
        { type: 'donut', x: { column: 'status' }, y: [{ column: 'delta', agg: 'sum' }] },
        ['donut_negative'],
      ],
      [
        'the sum of a ratio',
        { type: 'bar', x: { column: 'status' }, y: [{ column: 'price', agg: 'sum' }] },
        ['ratio_sum'],
      ],
      [
        'too many series',
        {
          type: 'line',
          x: { column: 'createdAt' },
          y: [{ column: 'amount', agg: 'sum' }],
          series: { column: 'city', topN: 12 },
        },
        ['series_count'],
      ],
      [
        'values of different scales on one axis',
        {
          type: 'line',
          x: { column: 'createdAt' },
          y: [
            { column: 'amount', agg: 'sum' },
            { column: 'qty', agg: 'sum' },
          ],
        },
        ['scale'],
      ],
      [
        'two at once',
        { type: 'donut', x: { column: 'city' }, y: [{ column: 'price', agg: 'sum' }] },
        ['donut_slices', 'ratio_sum'],
      ],
    ])('names %s — the pick is read, with the issue', (_name, spec, issues) => {
      const answer = read(specAnswer(spec))

      expect(answer).toMatchObject({ kind: 'ok', issues })
      expect(answer.kind === 'ok' ? answer.layer.patch.type : null).toBe(spec.type)
    })

    it('names nothing for a chart within the limits', () => {
      for (const spec of [
        BAR_BY_STATUS,
        { type: 'donut', x: { column: 'status' }, y: [{ column: 'amount', agg: 'sum' }] },
        { type: 'donut', x: { column: 'city' }, y: [{ column: 'amount', agg: 'sum' }], limit: { topN: 5 } },
        { type: 'bar', x: { column: 'status' }, y: [{ column: 'price', agg: 'avg' }] },
        {
          type: 'line',
          x: { column: 'createdAt' },
          y: [{ column: 'amount', agg: 'sum' }],
          series: { column: 'city', topN: 8 },
        },
      ]) {
        expect(read(specAnswer(spec)), JSON.stringify(spec)).toMatchObject({ kind: 'ok', issues: [] })
      }
    })
  })

  describe('the reason', () => {
    const reasonOf = (rationale: unknown) => {
      const answer = read(answerOf({ spec: BAR_BY_STATUS, ...(rationale === undefined ? {} : { rationale }) }))

      return answer.kind === 'ok' ? answer.layer.rationale : null
    }

    it('is folded into one line', () => {
      expect(reasonOf('  Totals   by status.\n\nSecond\tline.  ')).toBe('Totals by status. Second line.')
    })

    it('is cut at 200 characters', () => {
      expect(reasonOf('r'.repeat(500))).toBe('r'.repeat(200))
      expect(reasonOf('r'.repeat(200))).toBe('r'.repeat(200))
      expect(reasonOf(`${' '.repeat(50)}${'word '.repeat(60)}`)).toHaveLength(200)
    })

    // Fixed 2026-12-15. When the cut was made in UTF-16 units (`slice(0, 200)`), a two-unit character such as an emoji
    // at position 200 left only its first half, and the text ended in a broken character. Now it is 200 characters
    // (code points), using `cutText` in spec.ts, which also cuts titles and axis names.
    it('is not cut in the middle of a character', () => {
      const cut = reasonOf(`a${'\u{1F600}'.repeat(250)}`) ?? ''

      // An unpaired first half (high surrogate) at the end is a broken character.
      expect(/[\uD800-\uDBFF]$/.test(cut)).toBe(false)
      expect(Array.from(cut)).toHaveLength(200)
      expect(cut).toBe(`a${'\u{1F600}'.repeat(199)}`)
    })

    it('is empty when it is missing or not text', () => {
      expect(reasonOf(undefined)).toBe('')
      expect(reasonOf(null)).toBe('')
      expect(reasonOf(5)).toBe('')
      expect(reasonOf(['because'])).toBe('')
      expect(reasonOf('   ')).toBe('')
    })
  })
})

// ---------------------------------------------------------------------------
// One question
// ---------------------------------------------------------------------------

const CONSOLE = 'https://console.firebase.google.com/u/0/project/demo-project/firestore/databases/-default-/data'
const DATABASE = 'projects/demo-project/databases/(default)'
const SCOPE = `qb|${DATABASE}|collection|/orders`
const OTHER_SCOPE = `qb|${DATABASE}|collection|/users`

function builderUrl(query: string, scopeName = '/orders'): URL {
  const url = new URL(`${CONSOLE}/~2Forders`)

  url.searchParams.set('view', 'query-view')
  url.searchParams.set('scopeType', 'collection')
  url.searchParams.set('scopeName', scopeName)
  url.searchParams.set('query', query)

  return url
}

/** One query editor run arrived. Reads the run on that screen. */
function runEditor(stages: unknown[], results: unknown[]): ChartSource {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: DATABASE,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: JSON.stringify({ structuredPipeline: { pipeline: { stages } } }),
      firestorePipelineText: JSON.stringify([{ results }]),
    },
    {} as never,
  )

  const source = readChartSource('pipeline', new URL(`${CONSOLE}?view=editor-view`))

  if (source === null) {
    throw new Error('the run was not read')
  }

  return source
}

function sourceOf(patch: Partial<ChartSource> = {}): ChartSource {
  return {
    surface: 'query-builder',
    screen: 'firestore',
    scope: SCOPE,
    runKey: `${SCOPE}#1`,
    version: 0,
    isRealtime: false,
    arrivedAt: 1_765_800_000_000,
    rowCount: 12,
    pipelineRun: null,
    model: () => ORDERS,
    ...patch,
  }
}

/** [Gemini suggestion] was clicked on the run shown on screen. */
function ask(source: ChartSource = sourceOf(), messages = en): ChartSource {
  showChartSource(source)
  askChartGemini(source, messages)

  return source
}

/** Waits for the promise that reads the settings and for what follows it. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

type Sent = { prompt: string; autoSend: boolean; signal: AbortSignal; onPhase: (phase: GeminiAskPhase) => void }

/** The questions that the driver (`askConsoleGemini`) received. It is called only after the settings have been read. */
async function sent(): Promise<Sent[]> {
  await settled()

  return mocks.askConsoleGemini.mock.calls.map(([prompt, options]) => ({ prompt, ...options }))
}

/** The last question the driver received. */
async function lastSent(): Promise<Sent> {
  const last = (await sent()).at(-1)

  if (last === undefined) {
    throw new Error('Gemini was not asked')
  }

  return last
}

/** The analytics events sent: [tool, props]. */
const tracked = () => mocks.trackConsoleTool.mock.calls

const IDLE = { status: 'idle', scope: null, wait: 'gemini', failure: null, offer: null }
const DONE = { status: 'idle', scope: SCOPE, wait: 'gemini', failure: null, offer: null }

describe('askChartGemini', () => {
  it('starts idle', () => {
    expect(readChartGemini()).toEqual(IDLE)
  })

  it('shows that it is asking at once, then writes the question into the console Gemini', async () => {
    ask()

    expect(readChartGemini()).toEqual({ status: 'asking', scope: SCOPE, wait: 'gemini', failure: null, offer: null })
    expect(mocks.askConsoleGemini).not.toHaveBeenCalled()

    const asked = await sent()

    expect(asked).toHaveLength(1)
    expect(asked[0]?.prompt).toBe(chartPrompt(en, ORDERS))
    expect(asked[0]?.autoSend).toBe(true)
    expect(asked[0]?.signal.aborted).toBe(false)
    expect(mocks.readGeminiOptions).toHaveBeenCalledTimes(1)
    expect(readChartGemini().status).toBe('asking')
    expect(readChartScope(SCOPE).ai).toBeNull()
    expect(tracked()).toEqual([])
  })

  it('writes the question in the language of the console', async () => {
    ask(sourceOf(), ko)

    expect((await lastSent()).prompt).toBe(chartPrompt(ko, ORDERS))
  })

  it('leaves the sending to the user unless auto-send is on', async () => {
    mocks.readGeminiOptions.mockResolvedValue({ autoSend: false })
    ask()

    expect((await lastSent()).autoSend).toBe(false)
  })

  it('adds the request of the plain-words box when the query came from it', async () => {
    const url = builderUrl('1|WH|1|6/status|EQ|STR|4/paid')

    setUrl(url.href)
    noteAskedBuilderQuery('paid   orders by day', url)
    ask()

    const { prompt } = await lastSent()

    expect(prompt).toBe(chartPrompt(en, ORDERS, 'paid orders by day'))
    expect(prompt.split('\n')).toContain(en.resultChart.prompt.question('paid orders by day'))
  })

  it('adds no request for a query that was typed by hand', async () => {
    noteAskedBuilderQuery('paid orders by day', builderUrl('1|WH|1|6/status|EQ|STR|4/paid'))
    setUrl(builderUrl('1|WH|1|6/status|EQ|STR|4/open').href)
    ask()

    expect((await lastSent()).prompt).toBe(chartPrompt(en, ORDERS))
  })

  it('does not ask when the result cannot be read', async () => {
    const before = readChartGemini()

    ask(
      sourceOf({
        model: () => {
          throw new Error('no model')
        },
      }),
    )

    expect(await sent()).toEqual([])
    expect(readChartGemini()).toBe(before)
    expect(mocks.readGeminiOptions).not.toHaveBeenCalled()
    expect(tracked()).toEqual([])
  })

  describe('while waiting', () => {
    it('shows the line the Gemini panel calls for — set up Gemini, no permission', async () => {
      ask()

      const { onPhase } = await lastSent()
      const waitAfter = (phase: GeminiAskPhase) => {
        onPhase(phase)

        return readChartGemini().wait
      }

      expect(waitAfter({ phase: 'opening' })).toBe('gemini')
      expect(waitAfter({ phase: 'setup' })).toBe('setup')
      // The user clicked "Get started": the panel became a chat and the question went in.
      expect(waitAfter({ phase: 'typed' })).toBe('gemini')
      expect(waitAfter({ phase: 'no_permission' })).toBe('no_permission')
      expect(waitAfter({ phase: 'error' })).toBe('gemini')
      expect(waitAfter({ phase: 'setup' })).toBe('setup')
      expect(waitAfter({ phase: 'waiting' })).toBe('gemini')
      expect(readChartGemini()).toEqual({ status: 'asking', scope: SCOPE, wait: 'gemini', failure: null, offer: null })
      expect(tracked()).toEqual([])
    })

    it('keeps waiting while the answer is being written', async () => {
      ask()

      const { onPhase, signal } = await lastSent()

      onPhase({ phase: 'answering', text: 'Let me think about the best chart.' })
      onPhase({ phase: 'answering', text: 'Here:\n{ "candidateId": null, "spec": { "type": "ba' })
      // Even if text still being written fails a check, it waits until the end.
      onPhase({ phase: 'answering', text: BROKEN })
      onPhase({ phase: 'answering', text: UNKNOWN })

      expect(readChartGemini().status).toBe('asking')
      expect(signal.aborted).toBe(false)
      expect(await sent()).toHaveLength(1)
      expect(tracked()).toEqual([])
    })
  })

  describe('an answer that passes', () => {
    it('changes the chart — the pick becomes the Gemini layer of the scope, with its reason', async () => {
      ask()

      const { onPhase, signal } = await lastSent()

      onPhase({ phase: 'answered', text: PASS })

      expect(readChartGemini()).toEqual(DONE)
      expect(readChartScope(SCOPE).ai).toEqual({ patch: BAR_PATCH, rationale: 'Compare totals by status.' })
      expect(signal.aborted).toBe(true)
      expect(mocks.closeGeminiPanel).toHaveBeenCalledTimes(1)
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'applied', auto_send: true, same_as_rule: false }],
      ])
    })

    it('does not wait for the console to end the answer once the pick can be read', async () => {
      ask()

      const { onPhase, signal } = await lastSent()

      onPhase({ phase: 'answering', text: PASS })

      expect(readChartGemini()).toEqual(DONE)
      expect(readChartScope(SCOPE).ai?.patch).toEqual(BAR_PATCH)
      expect(signal.aborted).toBe(true)
      expect(tracked()).toHaveLength(1)
    })

    it('says when the pick is the rule chart', async () => {
      const [rule] = ORDERS.candidates

      if (rule === undefined) {
        throw new Error('a rule chart is needed')
      }

      ask()
      ;(await lastSent()).onPhase({
        phase: 'answered',
        text: answerOf({ candidateId: rule.id, rationale: 'The trend.' }),
      })

      expect(readChartScope(SCOPE).ai).toEqual({ patch: patchOfCandidate(rule), rationale: 'The trend.' })
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'applied', auto_send: true, same_as_rule: true }],
      ])
    })

    it('touches nothing but the Gemini layer of that scope', async () => {
      patchChartUser(OTHER_SCOPE, { type: 'donut' })
      ask()
      ;(await lastSent()).onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE).user).toEqual({})
      expect(readChartScope(SCOPE).view).toBe('table')
      expect(readChartScope(OTHER_SCOPE)).toMatchObject({ ai: null, user: { type: 'donut' } })
    })

    it('replaces the pick applied before', async () => {
      const earlier: AiLayer = { patch: { type: 'area' }, rationale: 'Earlier.' }

      setChartAi(SCOPE, earlier)
      ask()

      expect(readChartScope(SCOPE).ai).toBe(earlier)
      ;(await lastSent()).onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE).ai).toEqual({ patch: BAR_PATCH, rationale: 'Compare totals by status.' })
    })

    it('hears nothing more from the driver after it', async () => {
      ask()

      const { onPhase } = await lastSent()

      onPhase({ phase: 'answered', text: PASS })
      onPhase({ phase: 'answered', text: GUARDED })
      onPhase({ phase: 'closed' })
      onPhase({ phase: 'unavailable' })

      expect(readChartGemini()).toEqual(DONE)
      expect(readChartScope(SCOPE).ai?.patch).toEqual(BAR_PATCH)
      expect(tracked()).toHaveLength(1)
    })
  })

  describe('an answer that hits a guardrail', () => {
    const OFFER = { scope: SCOPE, runKey: `${SCOPE}#1`, layer: { patch: DONUT_PATCH, rationale: 'Share by city.' } }

    it('does not change the chart — the pick stays as an offer', async () => {
      ask()

      const { onPhase, signal } = await lastSent()

      onPhase({ phase: 'answered', text: GUARDED })

      expect(readChartScope(SCOPE).ai).toBeNull()
      expect(readChartGemini()).toEqual({ ...DONE, offer: OFFER })
      expect(signal.aborted).toBe(true)
      expect(mocks.closeGeminiPanel).toHaveBeenCalledTimes(1)
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'offered', auto_send: true, same_as_rule: false }],
      ])
    })

    it('applies the offer when the user picks it', async () => {
      ask()
      ;(await lastSent()).onPhase({ phase: 'answered', text: GUARDED })
      applyChartOffer()

      expect(readChartScope(SCOPE).ai).toEqual(OFFER.layer)
      expect(readChartGemini()).toEqual(DONE)
      // Clicking the chip is not counted separately.
      expect(tracked()).toHaveLength(1)

      applyChartOffer()

      expect(readChartScope(SCOPE).ai).toEqual(OFFER.layer)
    })

    it('keeps the pick applied before until the offer is picked', async () => {
      const earlier: AiLayer = { patch: { type: 'area' }, rationale: 'Earlier.' }

      setChartAi(SCOPE, earlier)
      ask()
      ;(await lastSent()).onPhase({ phase: 'answered', text: GUARDED })

      expect(readChartScope(SCOPE).ai).toBe(earlier)
    })

    it('drops the offer when asked again', async () => {
      const source = ask()

      ;(await lastSent()).onPhase({ phase: 'answered', text: GUARDED })
      askChartGemini(source, en)

      expect(readChartGemini()).toEqual({ status: 'asking', scope: SCOPE, wait: 'gemini', failure: null, offer: null })

      applyChartOffer()

      expect(readChartScope(SCOPE).ai).toBeNull()
    })

    it('has nothing to apply without an offer', () => {
      const before = readChartGemini()

      applyChartOffer()

      expect(readChartGemini()).toBe(before)
      expect(readChartScope(SCOPE).ai).toBeNull()
    })
  })

  describe('settings changed while waiting', () => {
    it('keeps the pick as an offer — what the user just chose is not overwritten', async () => {
      ask()

      const { onPhase } = await lastSent()

      patchChartUser(SCOPE, { type: 'area' })
      onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE)).toMatchObject({ ai: null, user: { type: 'area' } })
      expect(readChartGemini()).toEqual({
        ...DONE,
        offer: {
          scope: SCOPE,
          runKey: `${SCOPE}#1`,
          layer: { patch: BAR_PATCH, rationale: 'Compare totals by status.' },
        },
      })
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'offered', auto_send: true, same_as_rule: false }],
      ])

      applyChartOffer()

      expect(readChartScope(SCOPE)).toMatchObject({ ai: { patch: BAR_PATCH }, user: { type: 'area' } })
    })

    it('counts a reset of the settings as a change', async () => {
      patchChartUser(SCOPE, { type: 'area' })
      ask()

      const { onPhase } = await lastSent()

      resetChartUser(SCOPE)
      onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE).ai).toBeNull()
      expect(readChartGemini().offer?.layer.patch).toEqual(BAR_PATCH)
    })

    it('changes the chart when the settings were changed before asking, not after', async () => {
      patchChartUser(SCOPE, { type: 'area' })
      ask()
      ;(await lastSent()).onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE)).toMatchObject({ ai: { patch: BAR_PATCH }, user: { type: 'area' } })
      expect(readChartGemini().offer).toBeNull()
      expect(tracked()[0]?.[1]).toMatchObject({ outcome: 'applied' })
    })

    it('does not take hiding a series or switching the view for a change of settings', async () => {
      ask()

      const { onPhase } = await lastSent()

      setChartView(SCOPE, 'chart')
      toggleChartSeries(SCOPE, 'paid')
      onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE).ai?.patch).toEqual(BAR_PATCH)
      expect(readChartGemini().offer).toBeNull()
    })

    it('does not mind a change in another scope', async () => {
      ask()

      const { onPhase } = await lastSent()

      patchChartUser(OTHER_SCOPE, { type: 'area' })
      onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE).ai?.patch).toEqual(BAR_PATCH)
      expect(readChartScope(OTHER_SCOPE).ai).toBeNull()
    })
  })

  describe('an answer that cannot be read', () => {
    it('asks once more when auto-send is on, then fails', async () => {
      ask()

      const first = await lastSent()

      first.onPhase({ phase: 'setup' })
      first.onPhase({ phase: 'answered', text: BROKEN })

      const asked = await sent()
      const second = asked[1]

      if (second === undefined) {
        throw new Error('Gemini was not asked again')
      }

      expect(asked).toHaveLength(2)
      expect(readChartGemini()).toEqual({ status: 'asking', scope: SCOPE, wait: 'gemini', failure: null, offer: null })
      expect(first.signal.aborted).toBe(true)
      expect(second.prompt).toBe(first.prompt)
      expect(second.autoSend).toBe(true)
      expect(second.signal).not.toBe(first.signal)
      expect(second.signal.aborted).toBe(false)
      expect(tracked()).toEqual([])

      second.onPhase({ phase: 'answered', text: UNKNOWN })

      expect(readChartGemini()).toEqual({
        status: 'failed',
        scope: SCOPE,
        wait: 'gemini',
        failure: 'unreadable',
        offer: null,
      })
      expect(second.signal.aborted).toBe(true)
      expect(await sent()).toHaveLength(2)
      expect(readChartScope(SCOPE).ai).toBeNull()
      // A failed answer stays in the panel, where the user can read it.
      expect(mocks.closeGeminiPanel).not.toHaveBeenCalled()
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'failed', auto_send: true, failure_reason: 'unreadable' }],
      ])
    })

    it('changes the chart when the second answer passes', async () => {
      ask()
      ;(await lastSent()).onPhase({ phase: 'answered', text: UNKNOWN })
      ;(await lastSent()).onPhase({ phase: 'answered', text: PASS })

      expect(await sent()).toHaveLength(2)
      expect(readChartGemini()).toEqual(DONE)
      expect(readChartScope(SCOPE).ai?.patch).toEqual(BAR_PATCH)
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'applied', auto_send: true, same_as_rule: false }],
      ])
    })

    it('asks again for an answer with no pick at all', async () => {
      ask()
      ;(await lastSent()).onPhase({ phase: 'answered', text: 'I cannot recommend a chart for this.' })

      expect(await sent()).toHaveLength(2)
      expect(readChartGemini().status).toBe('asking')
      ;(await lastSent()).onPhase({ phase: 'answered', text: '' })

      expect(readChartGemini()).toMatchObject({ status: 'failed', failure: 'unreadable' })
      expect(await sent()).toHaveLength(2)
    })

    it('fails at once when the user sends the question — and can be asked again', async () => {
      mocks.readGeminiOptions.mockResolvedValue({ autoSend: false })

      const source = ask()
      const first = await lastSent()

      first.onPhase({ phase: 'answered', text: BROKEN })

      expect(await sent()).toHaveLength(1)
      expect(readChartGemini()).toEqual({
        status: 'failed',
        scope: SCOPE,
        wait: 'gemini',
        failure: 'unreadable',
        offer: null,
      })
      expect(first.signal.aborted).toBe(true)
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'failed', auto_send: false, failure_reason: 'unreadable' }],
      ])

      // [Try again]
      askChartGemini(source, en)

      expect(readChartGemini()).toEqual({ status: 'asking', scope: SCOPE, wait: 'gemini', failure: null, offer: null })

      const again = await sent()

      expect(again).toHaveLength(2)
      expect(again[1]?.prompt).toBe(first.prompt)
      again[1]?.onPhase({ phase: 'answered', text: PASS })

      expect(readChartGemini()).toEqual(DONE)
      expect(readChartScope(SCOPE).ai?.patch).toEqual(BAR_PATCH)
      expect(tracked()).toHaveLength(2)
    })
  })

  describe('the panel closed by the user', () => {
    it('stops — the rule chart stays', async () => {
      ask()

      const { onPhase } = await lastSent()

      onPhase({ phase: 'waiting' })
      onPhase({ phase: 'closed' })

      expect(readChartGemini()).toEqual(DONE)
      expect(readChartScope(SCOPE).ai).toBeNull()
      expect(mocks.closeGeminiPanel).not.toHaveBeenCalled()
      expect(tracked()).toEqual([['result_chart_ai', { screen: 'firestore', outcome: 'cancelled', auto_send: true }]])

      onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE).ai).toBeNull()
      expect(tracked()).toHaveLength(1)
    })

    it('stops from the set-up screen too, keeping the pick applied before', async () => {
      const earlier: AiLayer = { patch: { type: 'area' }, rationale: 'Earlier.' }

      setChartAi(SCOPE, earlier)
      ask()

      const { onPhase } = await lastSent()

      onPhase({ phase: 'setup' })
      onPhase({ phase: 'closed' })

      expect(readChartGemini().status).toBe('idle')
      expect(readChartScope(SCOPE).ai).toBe(earlier)
    })
  })

  describe('Gemini that cannot be used', () => {
    it('fails when the panel cannot be opened', async () => {
      ask()

      const { onPhase, signal } = await lastSent()

      onPhase({ phase: 'opening' })
      onPhase({ phase: 'unavailable' })

      expect(readChartGemini()).toEqual({
        status: 'failed',
        scope: SCOPE,
        wait: 'gemini',
        failure: 'gemini',
        offer: null,
      })
      expect(signal.aborted).toBe(true)
      expect(readChartScope(SCOPE).ai).toBeNull()
      expect(await sent()).toHaveLength(1)
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'failed', auto_send: true, failure_reason: 'gemini' }],
      ])
    })

    it('fails when the setting cannot be read', async () => {
      mocks.readGeminiOptions.mockRejectedValue(new Error('storage is gone'))
      ask()

      expect(await sent()).toEqual([])
      expect(readChartGemini()).toMatchObject({ status: 'failed', scope: SCOPE, failure: 'gemini' })
      expect(tracked()).toEqual([
        ['result_chart_ai', { screen: 'firestore', outcome: 'failed', auto_send: false, failure_reason: 'gemini' }],
      ])
    })

    it('fails when the driver throws', async () => {
      mocks.askConsoleGemini.mockImplementation(() => {
        throw new Error('the console changed')
      })
      ask()
      await settled()

      expect(readChartGemini()).toMatchObject({ status: 'failed', scope: SCOPE, failure: 'gemini' })
      expect(tracked()).toHaveLength(1)
    })
  })

  describe('a result that changed while waiting', () => {
    it('drops the pick of the earlier run', async () => {
      ask()

      const { onPhase } = await lastSent()

      // It was run again, so the run on screen has changed.
      showChartSource(sourceOf({ runKey: `${SCOPE}#2` }))
      onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE).ai).toBeNull()
      expect(readChartGemini()).toEqual(DONE)
      expect(mocks.closeGeminiPanel).toHaveBeenCalledTimes(1)
      expect(tracked()).toEqual([['result_chart_ai', { screen: 'firestore', outcome: 'cancelled', auto_send: true }]])
    })

    it('drops the pick when no result is on the screen any more', async () => {
      ask()

      const { onPhase } = await lastSent()

      showChartSource(null)
      onPhase({ phase: 'answered', text: GUARDED })

      expect(readChartScope(SCOPE).ai).toBeNull()
      expect(readChartGemini().offer).toBeNull()
      expect(tracked()[0]?.[1]).toMatchObject({ outcome: 'cancelled' })
    })

    it('keeps the pick when the same run was only read again', async () => {
      const source = ask()
      const { onPhase } = await lastSent()

      // A new object of the same run (the gate reads afresh every time it looks).
      showChartSource({ ...source })
      onPhase({ phase: 'answered', text: PASS })

      expect(readChartScope(SCOPE).ai?.patch).toEqual(BAR_PATCH)
    })
  })

  describe('one ask per tab', () => {
    const users = modelOf(
      inputOf(Array.from({ length: 6 }, (_, index) => ({ plan: ['free', 'pro'][index % 2], seats: index + 1 }))),
      { collection: 'users', clauses: [] },
    )
    const usersSource = () =>
      sourceOf({ scope: OTHER_SCOPE, runKey: `${OTHER_SCOPE}#1`, model: () => users, screen: 'firestore_editor' })

    it('stops the earlier ask when asked again', async () => {
      ask()

      const first = await lastSent()
      const second = usersSource()

      showChartSource(second)
      askChartGemini(second, en)

      expect(first.signal.aborted).toBe(true)
      expect(readChartGemini()).toEqual({
        status: 'asking',
        scope: OTHER_SCOPE,
        wait: 'gemini',
        failure: null,
        offer: null,
      })
      // The earlier question counts as canceled: one event whenever a question ends.
      expect(tracked().map(([, properties]) => properties)).toEqual([
        { screen: 'firestore', outcome: 'cancelled', auto_send: true },
      ])

      const asked = await sent()

      expect(asked).toHaveLength(2)
      expect(asked[1]?.prompt).toBe(chartPrompt(en, users))
      expect(asked[1]?.signal.aborted).toBe(false)

      // Late messages from the earlier question are ignored.
      first.onPhase({ phase: 'setup' })
      first.onPhase({ phase: 'answered', text: PASS })
      first.onPhase({ phase: 'closed' })

      expect(readChartGemini()).toMatchObject({ status: 'asking', scope: OTHER_SCOPE, wait: 'gemini' })
      expect(readChartScope(SCOPE).ai).toBeNull()

      asked[1]?.onPhase({
        phase: 'answered',
        text: specAnswer(
          { type: 'bar', x: { column: 'plan' }, y: [{ column: 'seats', agg: 'sum' }] },
          'Seats by plan.',
        ),
      })

      expect(readChartScope(OTHER_SCOPE).ai).toEqual({
        patch: { type: 'bar', 'x.column': 'plan', y: ['seats'], 'y.agg': ['sum'] },
        rationale: 'Seats by plan.',
      })
      expect(readChartScope(SCOPE).ai).toBeNull()
      expect(tracked().at(-1)?.[1]).toMatchObject({ screen: 'firestore_editor', outcome: 'applied' })
    })

    // Fixed 2026-12-15. When the earlier question was cut off before `model()` was called, a throw from the new
    // result's `model()` meant that the new question never started while the earlier one was already cut off, so the
    // snapshot stayed "asking" forever (without an analytics event either). Now the earlier one is cut off only when
    // the new one can start.
    it('leaves the earlier ask running when the new result cannot be read', async () => {
      ask()

      const first = await lastSent()

      askChartGemini(
        sourceOf({
          runKey: `${SCOPE}#2`,
          model: () => {
            throw new Error('no model')
          },
        }),
        en,
      )

      expect(first.signal.aborted).toBe(false)
      expect(readChartGemini()).toMatchObject({ status: 'asking', scope: SCOPE })
      expect(tracked()).toEqual([])

      // The earlier question ends with its own answer.
      first.onPhase({ phase: 'answered', text: PASS })

      expect(readChartGemini().status).toBe('idle')
      expect(readChartScope(SCOPE).ai).not.toBeNull()
      expect(tracked().map((call) => call[1]?.outcome)).toEqual(['applied'])
    })

    it('writes only the last question when two asks come before the setting is read', async () => {
      const first = sourceOf()
      const second = usersSource()

      askChartGemini(first, en)
      askChartGemini(second, en)

      const asked = await sent()

      expect(asked).toHaveLength(1)
      expect(asked[0]?.prompt).toBe(chartPrompt(en, users))
      expect(readChartGemini()).toMatchObject({ status: 'asking', scope: OTHER_SCOPE })
    })
  })
})

describe('stopChartGemini', () => {
  it('stops asking — the Gemini panel is left as it is', async () => {
    ask()

    const { onPhase, signal } = await lastSent()

    onPhase({ phase: 'setup' })
    stopChartGemini()

    expect(readChartGemini()).toEqual({ ...DONE, wait: 'setup' })
    expect(signal.aborted).toBe(true)
    expect(mocks.closeGeminiPanel).not.toHaveBeenCalled()
    expect(tracked()).toEqual([['result_chart_ai', { screen: 'firestore', outcome: 'cancelled', auto_send: true }]])

    onPhase({ phase: 'answered', text: PASS })

    expect(readChartScope(SCOPE).ai).toBeNull()
    expect(tracked()).toHaveLength(1)
  })

  it('stops before the question was written', async () => {
    ask()
    stopChartGemini()

    expect(readChartGemini().status).toBe('idle')
    expect(await sent()).toEqual([])
    expect(tracked()).toHaveLength(1)
    expect(tracked()[0]?.[1]).toMatchObject({ screen: 'firestore', outcome: 'cancelled' })
  })

  it('does nothing when nothing is being asked', async () => {
    const before = readChartGemini()

    stopChartGemini()

    expect(readChartGemini()).toBe(before)

    ask()
    ;(await lastSent()).onPhase({ phase: 'answered', text: GUARDED })

    const offered = readChartGemini()

    stopChartGemini()

    expect(readChartGemini()).toBe(offered)
    expect(tracked()).toHaveLength(1)
  })
})

describe('renewChartGemini', () => {
  const NEXT_RUN = `${SCOPE}#2`

  /** A suggestion stopped by a guardrail and shown as a chip (a donut of `city`). */
  async function offered(): Promise<void> {
    ask()
    ;(await lastSent()).onPhase({ phase: 'answered', text: GUARDED })

    expect(readChartGemini().offer?.runKey).toBe(`${SCOPE}#1`)
  }

  it('moves the offer to the new run when every column it uses is still there', async () => {
    await offered()

    const withoutNote = inputOf(
      Array.from({ length: 4 }, (_, index) => ({ city: `city${index}`, amount: index + 1, extra: index })),
    )

    renewChartGemini(SCOPE, NEXT_RUN, withoutNote.profile)

    expect(readChartGemini()).toEqual({
      ...DONE,
      offer: { scope: SCOPE, runKey: NEXT_RUN, layer: { patch: DONUT_PATCH, rationale: 'Share by city.' } },
    })

    applyChartOffer()

    expect(readChartScope(SCOPE).ai).toEqual({ patch: DONUT_PATCH, rationale: 'Share by city.' })
  })

  it('drops the offer when a column it uses is gone', async () => {
    await offered()
    renewChartGemini(SCOPE, NEXT_RUN, inputOf([{ status: 'paid', amount: 1 }]).profile)

    expect(readChartGemini()).toEqual(DONE)
  })

  it('drops the offer when a column it uses cannot be used any more', async () => {
    await offered()
    renewChartGemini(SCOPE, NEXT_RUN, inputOf([{ city: ['a', 'b'], amount: 1 }]).profile)

    expect(readChartGemini().offer).toBeNull()
  })

  it('drops the offer when the new result cannot be read', async () => {
    await offered()
    renewChartGemini(SCOPE, NEXT_RUN, null)

    expect(readChartGemini()).toEqual(DONE)

    // A chip that has been cleared has nothing to apply.
    applyChartOffer()

    expect(readChartScope(SCOPE).ai).toBeNull()
  })

  it('takes the failure line of the earlier result away', async () => {
    ask()
    ;(await lastSent()).onPhase({ phase: 'unavailable' })
    renewChartGemini(SCOPE, NEXT_RUN, orders.profile)

    expect(readChartGemini()).toEqual(DONE)
    // The failure was already counted. Clearing it is not an event.
    expect(tracked()).toHaveLength(1)
  })

  it("leaves the pick that was applied — the Gemini layer is the state store's to keep or drop", async () => {
    ask()
    ;(await lastSent()).onPhase({ phase: 'answered', text: PASS })
    renewChartGemini(SCOPE, NEXT_RUN, null)

    expect(readChartScope(SCOPE).ai?.patch).toEqual(BAR_PATCH)
  })

  it('stops the ask about the earlier result', async () => {
    ask()

    const { onPhase, signal } = await lastSent()

    renewChartGemini(SCOPE, NEXT_RUN, orders.profile)

    expect(readChartGemini()).toEqual(DONE)
    expect(signal.aborted).toBe(true)
    expect(tracked()).toEqual([['result_chart_ai', { screen: 'firestore', outcome: 'cancelled', auto_send: true }]])

    onPhase({ phase: 'answered', text: PASS })

    expect(readChartScope(SCOPE).ai).toBeNull()
  })

  it('leaves another scope alone — its ask, its offer, its failure line', async () => {
    const OTHER_RUN = `${OTHER_SCOPE}#5`

    ask()

    const { onPhase, signal } = await lastSent()

    renewChartGemini(OTHER_SCOPE, OTHER_RUN, orders.profile)

    expect(readChartGemini().status).toBe('asking')
    expect(signal.aborted).toBe(false)

    onPhase({ phase: 'answered', text: GUARDED })

    const offeredThere = readChartGemini()

    renewChartGemini(OTHER_SCOPE, OTHER_RUN, orders.profile)
    renewChartGemini(OTHER_SCOPE, OTHER_RUN, null)

    expect(readChartGemini()).toBe(offeredThere)
    expect(offeredThere.offer).toMatchObject({ scope: SCOPE, runKey: `${SCOPE}#1` })

    const source = ask()

    ;(await lastSent()).onPhase({ phase: 'unavailable' })
    renewChartGemini(OTHER_SCOPE, OTHER_RUN, null)

    expect(readChartGemini()).toMatchObject({ status: 'failed', scope: source.scope, failure: 'gemini' })
  })

  it('has nothing to move without an offer', () => {
    const before = readChartGemini()

    renewChartGemini(SCOPE, NEXT_RUN, orders.profile)

    expect(readChartGemini()).toBe(before)
  })
})

describe('the snapshot', () => {
  it('is the same object until something changes — and a new one when it does', async () => {
    const idle = readChartGemini()

    expect(readChartGemini()).toBe(idle)

    ask()

    const asking = readChartGemini()

    expect(asking).not.toBe(idle)
    expect(readChartGemini()).toBe(asking)
    ;(await lastSent()).onPhase({ phase: 'setup' })

    expect(readChartGemini()).not.toBe(asking)
    expect(asking.wait).toBe('gemini')
  })

  it('draws a component that reads it again on every change', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

    const seen: string[] = []

    function Probe() {
      const gemini = useChartGemini()
      const line =
        gemini.status === 'asking'
          ? `asking:${gemini.wait}`
          : gemini.status === 'failed'
            ? `failed:${gemini.failure}`
            : gemini.offer === null
              ? 'idle'
              : 'idle:offer'

      if (seen.at(-1) !== line) {
        seen.push(line)
      }

      return null
    }

    const container = document.createElement('div')

    document.body.append(container)

    const root = createRoot(container)

    await act(async () => {
      root.render(createElement(Probe))
    })
    await act(async () => {
      ask()
      await settled()
    })

    const { onPhase } = await lastSent()

    await act(async () => {
      onPhase({ phase: 'setup' })
    })
    await act(async () => {
      onPhase({ phase: 'answered', text: GUARDED })
    })
    await act(async () => {
      applyChartOffer()
    })
    await act(async () => {
      ask()
      await settled()
    })
    await act(async () => {
      mocks.askConsoleGemini.mock.calls.at(-1)?.[1].onPhase({ phase: 'unavailable' })
    })

    expect(seen).toEqual([
      'idle',
      'asking:gemini',
      'asking:setup',
      'idle:offer',
      'idle',
      'asking:gemini',
      'failed:gemini',
    ])

    await act(async () => {
      root.unmount()
    })
  })
})

describe('analytics', () => {
  /** One question from start to finish, for each way it can end. */
  const endings: { name: string; run: () => Promise<void> }[] = [
    {
      name: 'applied',
      run: async () => {
        ask()
        ;(await lastSent()).onPhase({ phase: 'answered', text: PASS })
      },
    },
    {
      name: 'offered by a guardrail',
      run: async () => {
        ask()
        ;(await lastSent()).onPhase({ phase: 'answered', text: GUARDED })
        applyChartOffer()
      },
    },
    {
      name: 'offered after a change of settings',
      run: async () => {
        ask()

        const { onPhase } = await lastSent()

        patchChartUser(SCOPE, { 'x.column': 'city' })
        onPhase({ phase: 'answered', text: PASS })
      },
    },
    {
      name: 'failed twice',
      run: async () => {
        ask()
        ;(await lastSent()).onPhase({ phase: 'answered', text: BROKEN })
        ;(await lastSent()).onPhase({ phase: 'answered', text: UNKNOWN })
      },
    },
    {
      name: 'failed then applied',
      run: async () => {
        ask()
        ;(await lastSent()).onPhase({ phase: 'answered', text: BROKEN })
        ;(await lastSent()).onPhase({ phase: 'answered', text: PASS })
      },
    },
    {
      name: 'no panel',
      run: async () => {
        ask()
        ;(await lastSent()).onPhase({ phase: 'unavailable' })
      },
    },
    {
      name: 'closed',
      run: async () => {
        ask()
        ;(await lastSent()).onPhase({ phase: 'closed' })
      },
    },
    {
      name: 'stopped',
      run: async () => {
        ask()
        await lastSent()
        stopChartGemini()
      },
    },
    {
      name: 'another result',
      run: async () => {
        ask()

        const { onPhase } = await lastSent()

        showChartSource(sourceOf({ runKey: `${SCOPE}#2` }))
        onPhase({ phase: 'answered', text: PASS })
      },
    },
    {
      // Asking again cancels the earlier question. The later one has not ended yet.
      name: 'asked again',
      run: async () => {
        ask()
        await lastSent()
        ask(sourceOf({ runKey: `${SCOPE}#2` }))
      },
    },
  ]

  it.each(endings)('sends one result_chart_ai when an ask ends — $name', async ({ run }) => {
    await run()
    await settled()

    expect(tracked()).toHaveLength(1)
    expect(tracked()[0]?.[0]).toBe('result_chart_ai')
  })

  it('sends nothing while the ask is still running', async () => {
    ask()

    const { onPhase } = await lastSent()

    onPhase({ phase: 'opening' })
    onPhase({ phase: 'setup' })
    onPhase({ phase: 'typed' })
    onPhase({ phase: 'waiting' })
    onPhase({ phase: 'answering', text: 'Thinking…' })

    expect(tracked()).toEqual([])
  })

  it('names the screen of the result', async () => {
    for (const screen of ['firestore', 'firestore_editor', 'firestore_mongo'] as const) {
      ask(sourceOf({ screen, runKey: `${SCOPE}#${screen}` }))
      ;(await lastSent()).onPhase({ phase: 'closed' })
    }

    expect(tracked().map((call) => call[1]?.screen)).toEqual(['firestore', 'firestore_editor', 'firestore_mongo'])
  })

  it('carries closed words only — no question, answer, reason, field name or path', async () => {
    for (const ending of endings) {
      await ending.run()
      await settled()
      resetChartGemini()
      resetChartState()
      resetShownChartSource()
    }

    const allowed: { [key: string]: unknown[] } = {
      screen: ['firestore'],
      outcome: ['applied', 'offered', 'failed', 'cancelled'],
      auto_send: [true, false],
      same_as_rule: [true, false],
      failure_reason: ['gemini', 'unreadable'],
    }

    expect(tracked()).toHaveLength(endings.length)

    for (const [tool, props] of tracked()) {
      expect(tool).toBe('result_chart_ai')

      for (const [key, value] of Object.entries(props ?? {})) {
        expect(Object.keys(allowed), key).toContain(key)
        expect(allowed[key], `${key}: ${String(value)}`).toContain(value)
      }
    }

    const sentOut = JSON.stringify(tracked())

    for (const word of [
      ...orders.profile.columns.map((column) => column.key),
      'orders',
      'demo-project',
      'Compare',
      'Share by',
      'where',
      'limit',
      SCOPE,
    ]) {
      expect(sentOut, word).not.toContain(word)
    }

    expect(new Set(tracked().map((call) => call[1]?.outcome))).toEqual(
      new Set(['applied', 'offered', 'failed', 'cancelled']),
    )
  })

  it('says whether the pick was the rule chart only when a pick was read', async () => {
    for (const ending of endings) {
      await ending.run()
      await settled()
      resetChartGemini()
      resetChartState()
      resetShownChartSource()
    }

    for (const [, props] of tracked()) {
      const outcome = props?.outcome

      expect('same_as_rule' in (props ?? {}), String(outcome)).toBe(outcome === 'applied' || outcome === 'offered')
      expect('failure_reason' in (props ?? {}), String(outcome)).toBe(outcome === 'failed')
    }
  })
})
