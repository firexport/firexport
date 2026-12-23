/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  askedQuestionOf,
  noteAskedBuilderQuery,
  noteAskedEditorQuery,
  resetAskedQueries,
} from '../entrypoints/app.content/firestore/chart/asked'
import { chartPrompt } from '../entrypoints/app.content/firestore/chart/gemini'
import { recommendCharts } from '../entrypoints/app.content/firestore/chart/recommend'
import { pipelineRunKey } from '../entrypoints/app.content/firestore/chart/source'
import type { ChartModel } from '../entrypoints/app.content/firestore/chart/source'
import {
  pipelineRunStamp,
  resetPipelineRuns,
  saveFirestorePipelineRun,
} from '../entrypoints/app.content/firestore/pipeline'
import { QUESTION_TEXT_MAX } from '../entrypoints/app.content/firestore/quickQuery/question'
import { MESSAGES } from '../utils/i18n/messages'
import { en } from '../utils/i18n/messages/en'
import { inputOf } from './helpers/chartRows'

// **This is a regression test.** The queries made by "Query in plain words" and the text of their requests (2026-12-15,
// firestore/chart/asked.ts). That text goes into the question for the Gemini suggestion.
// What it protects:
//
//  - A request belongs **only to the results of the query it made**. For the query builder that means the same run key
//    (database, scope, query text): it stays when the same query runs again, and is not attached if the query, scope or
//    database differs.
//  - For the query editor, the request is tied to one run if the editor text is exactly what was written **when the
//    response arrives** (trailing spaces on lines are ignored). Running the same text again moves it to the new run.
//    Running edited text forgets it, and it does not come back if the text is restored later. If the text cannot be
//    read in full, nothing is tied.
//  - A run of another database neither ties this database's request nor makes it forgotten.
//  - The text gets the same cleanup as in "Query in plain words" (single spaces, backticks → single quotes, 500
//    characters), so it does not break the frame of the question (the code block).
//  - In the question it is one line right after the query line. Without a request there is no such line. This holds in
//    all nine languages.
//
// **What this does not prove:** when the natural language field really calls these functions (`ask` in
// QuickQueryButton.tsx, after running the answer), that the console does not reshape the `query` of the URL we send (if
// it did, the key would differ and the request would not be attached, which errs on the safe side), and reading the
// text of the real editor (CodeMirror; see the consoleEditor tests).

const mocks = vi.hoisted(() => ({
  readEditorText: vi.fn((): { ok: true; text: string } | { ok: false; reason: 'missing' | 'partial' } => ({
    ok: false,
    reason: 'missing',
  })),
}))

vi.mock('../entrypoints/app.content/firestore/consoleEditor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/consoleEditor')>()),
  readEditorText: mocks.readEditorText,
}))

const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'
const DB = 'projects/demo/databases/(default)'
const OTHER_DB = 'projects/demo/databases/second'

function builderUrl(query: string, scopeName = '/orders', database = '-default-'): URL {
  const url = new URL(BASE.replace('-default-', database))

  url.searchParams.set('view', 'query-view')
  url.searchParams.set('scopeType', 'collection')
  url.searchParams.set('scopeName', scopeName)
  url.searchParams.set('query', query)

  return url
}

function editorUrl(database = '-default-'): URL {
  const url = new URL(BASE.replace('-default-', database))

  url.searchParams.set('view', 'editor-view')

  return url
}

const QUERY = '1|WH|1|6/status|EQ|STR|4/paid|LIM|3/100'

/** One query editor run arrived. The shape of the response is not checked here (pipeline.test.ts). */
function arrive(database: string, status = 200): number {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: status,
      firestorePipelineRequest: null,
      firestorePipelineText: status === 200 ? '[]' : null,
    },
    {} as any,
  )

  const stamp = pipelineRunStamp(database)

  if (stamp === undefined) {
    throw new Error('the run was not recorded')
  }

  return stamp.id
}

function editorSource(database: string, stampId: number) {
  return { surface: 'pipeline' as const, runKey: pipelineRunKey(database, stampId) }
}

const BUILDER = { surface: 'query-builder' as const, runKey: 'any' }
const CODE = 'db.pipeline()\n  .collection("orders")\n  .where(field("status").equal("paid"))'

beforeEach(() => {
  mocks.readEditorText.mockReturnValue({ ok: true, text: CODE })
})

afterEach(() => {
  resetAskedQueries()
  resetPipelineRuns()
  vi.clearAllMocks()
})

describe('query builder: tied to the run key', () => {
  it('belongs to the results of that query, and stays when it runs again (same run key)', () => {
    noteAskedBuilderQuery('paid orders this month', builderUrl(QUERY))

    expect(askedQuestionOf(BUILDER, builderUrl(QUERY))).toBe('paid orders this month')
    expect(askedQuestionOf({ surface: 'query-builder', runKey: 'another run' }, builderUrl(QUERY))).toBe(
      'paid orders this month',
    )
  })

  it('is not attached if the query, scope or database differs', () => {
    noteAskedBuilderQuery('paid orders this month', builderUrl(QUERY))

    expect(askedQuestionOf(BUILDER, builderUrl(QUERY.replace('4/paid', '4/open')))).toBeNull()
    expect(askedQuestionOf(BUILDER, builderUrl(QUERY, '/invoices'))).toBeNull()
    expect(askedQuestionOf(BUILDER, builderUrl(QUERY, '/orders', 'second'))).toBeNull()
    // Not a query builder URL (it has no `query`).
    expect(askedQuestionOf(BUILDER, editorUrl())).toBeNull()
  })

  it('remembers nothing for an empty text or when the URL is not a query builder URL', () => {
    noteAskedBuilderQuery('paid orders', editorUrl())
    noteAskedBuilderQuery('   \n ', builderUrl(QUERY))

    expect(askedQuestionOf(BUILDER, builderUrl(QUERY))).toBeNull()
  })

  it('cleans the text up like "Query in plain words": single spaces, backticks to single quotes, 500 characters', () => {
    noteAskedBuilderQuery('  orders\nwith `status`\t paid  ', builderUrl(QUERY))

    expect(askedQuestionOf(BUILDER, builderUrl(QUERY))).toBe("orders with 'status' paid")

    noteAskedBuilderQuery('가'.repeat(QUESTION_TEXT_MAX + 50), builderUrl(QUERY))

    expect(askedQuestionOf(BUILDER, builderUrl(QUERY))).toBe('가'.repeat(QUESTION_TEXT_MAX))
  })

  it('keeps the later wording when the same query is asked for in other words', () => {
    noteAskedBuilderQuery('first words', builderUrl(QUERY))
    noteAskedBuilderQuery('second words', builderUrl(QUERY))

    expect(askedQuestionOf(BUILDER, builderUrl(QUERY))).toBe('second words')
  })

  it('remembers up to twenty and then forgets the one asked longest ago', () => {
    const queryOf = (index: number) => `1|LIM|${String(index).length}/${index}`

    for (let index = 1; index <= 20; index += 1) {
      noteAskedBuilderQuery(`question ${index}`, builderUrl(queryOf(index)))
    }

    // The first one was asked again, so it moves to the end.
    noteAskedBuilderQuery('question 1 again', builderUrl(queryOf(1)))
    noteAskedBuilderQuery('question 21', builderUrl(queryOf(21)))

    expect(askedQuestionOf(BUILDER, builderUrl(queryOf(2)))).toBeNull()
    expect(askedQuestionOf(BUILDER, builderUrl(queryOf(1)))).toBe('question 1 again')
    expect(askedQuestionOf(BUILDER, builderUrl(queryOf(3)))).toBe('question 3')
    expect(askedQuestionOf(BUILDER, builderUrl(queryOf(21)))).toBe('question 21')
  })
})

describe('query editor: tied to one run by the text at the time the response arrives', () => {
  it('has no request before the response, then attaches to the run that arrives with the text unchanged (ignoring trailing spaces)', () => {
    const before = arrive(DB)

    noteAskedEditorQuery(DB, 'paid orders')

    // The result on screen is still the previous run.
    expect(askedQuestionOf(editorSource(DB, before), editorUrl())).toBeNull()

    mocks.readEditorText.mockReturnValue({ ok: true, text: `${CODE.replace('\n', '  \n')}\n` })

    const run = arrive(DB)

    expect(askedQuestionOf(editorSource(DB, run), editorUrl())).toBe('paid orders')
    expect(askedQuestionOf(editorSource(DB, before), editorUrl())).toBeNull()
  })

  it('moves to the new run when the same text runs again', () => {
    noteAskedEditorQuery(DB, 'paid orders')

    const first = arrive(DB)
    const second = arrive(DB)

    expect(askedQuestionOf(editorSource(DB, second), editorUrl())).toBe('paid orders')
    expect(askedQuestionOf(editorSource(DB, first), editorUrl())).toBeNull()
  })

  it('forgets the request when edited text runs, and does not bring it back when the text is restored and run again', () => {
    noteAskedEditorQuery(DB, 'paid orders')

    const first = arrive(DB)

    expect(askedQuestionOf(editorSource(DB, first), editorUrl())).toBe('paid orders')

    mocks.readEditorText.mockReturnValue({ ok: true, text: `${CODE}\n  .limit(5)` })

    const edited = arrive(DB)

    expect(askedQuestionOf(editorSource(DB, edited), editorUrl())).toBeNull()
    expect(askedQuestionOf(editorSource(DB, first), editorUrl())).toBeNull()

    mocks.readEditorText.mockReturnValue({ ok: true, text: CODE })

    const reverted = arrive(DB)

    expect(askedQuestionOf(editorSource(DB, reverted), editorUrl())).toBeNull()
  })

  it('does not attach when only the text is restored while the result of the edited text is shown: tying happens when the response arrives', () => {
    noteAskedEditorQuery(DB, 'paid orders')
    mocks.readEditorText.mockReturnValue({ ok: true, text: `${CODE}\n  .limit(5)` })

    const edited = arrive(DB)

    mocks.readEditorText.mockReturnValue({ ok: true, text: CODE })

    expect(askedQuestionOf(editorSource(DB, edited), editorUrl())).toBeNull()
  })

  it('is neither tied nor forgotten by a run of another database', () => {
    noteAskedEditorQuery(DB, 'paid orders')
    // The editor of the other database has different text.
    mocks.readEditorText.mockReturnValue({ ok: true, text: 'db.pipeline().collection("users")' })

    const other = arrive(OTHER_DB)

    expect(askedQuestionOf(editorSource(OTHER_DB, other), editorUrl('second'))).toBeNull()

    mocks.readEditorText.mockReturnValue({ ok: true, text: CODE })

    const run = arrive(DB)

    expect(askedQuestionOf(editorSource(DB, run), editorUrl())).toBe('paid orders')
    // Only on the URL of that database.
    expect(askedQuestionOf(editorSource(DB, run), editorUrl('second'))).toBeNull()
  })

  it('attaches to the next run of the same text after a failed run', () => {
    noteAskedEditorQuery(DB, 'paid orders')
    arrive(DB, 400)

    const run = arrive(DB)

    expect(askedQuestionOf(editorSource(DB, run), editorUrl())).toBe('paid orders')
  })

  it('ties nothing if the editor text cannot be read in full, either when writing or when the response arrives', () => {
    mocks.readEditorText.mockReturnValue({ ok: false, reason: 'partial' })
    noteAskedEditorQuery(DB, 'paid orders')
    mocks.readEditorText.mockReturnValue({ ok: true, text: CODE })

    expect(askedQuestionOf(editorSource(DB, arrive(DB)), editorUrl())).toBeNull()

    noteAskedEditorQuery(DB, 'paid orders')
    mocks.readEditorText.mockReturnValue({ ok: false, reason: 'partial' })

    expect(askedQuestionOf(editorSource(DB, arrive(DB)), editorUrl())).toBeNull()

    // It was forgotten at the run that arrived while the text was unreadable, so the next run has none either.
    mocks.readEditorText.mockReturnValue({ ok: true, text: CODE })

    expect(askedQuestionOf(editorSource(DB, arrive(DB)), editorUrl())).toBeNull()
  })

  it('does not remember an empty text, and drops the earlier request too (the editor text now belongs to another request)', () => {
    noteAskedEditorQuery(DB, 'paid orders')
    noteAskedEditorQuery(DB, '  ')

    expect(askedQuestionOf(editorSource(DB, arrive(DB)), editorUrl())).toBeNull()
  })

  it('does not mix with the requests of the query builder', () => {
    noteAskedBuilderQuery('builder words', builderUrl(QUERY))
    noteAskedEditorQuery(DB, 'editor words')

    const run = arrive(DB)

    expect(askedQuestionOf(editorSource(DB, run), builderUrl(QUERY))).toBe('editor words')
    expect(askedQuestionOf(BUILDER, builderUrl(QUERY))).toBe('builder words')
  })
})

describe('the line in the question (chartPrompt)', () => {
  function modelOf(): ChartModel {
    const input = inputOf(
      [
        { status: 'paid', total: 10 },
        { status: 'open', total: 20 },
        { status: 'paid', total: 30 },
      ],
      {},
    )

    return {
      input,
      candidates: recommendCharts(input),
      outline: { collection: 'orders', clauses: ['where status ==', 'limit 100'] },
    }
  }

  it('comes right after the query line and before the row count', () => {
    const lines = chartPrompt(en, modelOf(), 'paid orders this month').split('\n')
    const at = lines.indexOf('The query came from this request: paid orders this month')

    expect(at).toBeGreaterThan(0)
    expect(lines[at - 1]).toBe('Query: where status ==, limit 100')
    expect(lines[at + 1]).toBe('Rows: 3')
  })

  it('is absent without a request, and the rest is identical to the character', () => {
    const model = modelOf()
    const withQuestion = chartPrompt(en, model, 'paid orders this month')

    expect(chartPrompt(en, model)).toBe(chartPrompt(en, model, null))
    expect(chartPrompt(en, model)).not.toContain('request')
    expect(withQuestion.split('\n').filter((line) => !line.includes('paid orders this month'))).toEqual(
      chartPrompt(en, model).split('\n'),
    )
  })

  it.each(Object.entries(MESSAGES))('%s: contains the request unchanged on one line', (_language, t) => {
    const lines = chartPrompt(t, modelOf(), 'paid orders this month').split('\n')

    expect(lines.filter((line) => line.includes('paid orders this month'))).toHaveLength(1)
    // The frame of the question is unchanged: no language has a backtick that would open a code block (the answer could
    // not be found then; see the header comment of question.ts).
    expect(lines.join('\n')).not.toContain('`')
  })
})
