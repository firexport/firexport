import { beforeEach, describe, expect, it } from 'vitest'

import {
  errorText,
  isCodeError,
  isEmptyResult,
  lastRunLines,
  plainForGemini,
  resultShape,
} from '../entrypoints/app.content/firestore/jsQuery/lastRun'
import type { JsQueryError, JsValue } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import {
  asksOf,
  MAX_ASKS,
  readJsCodeChange,
  rememberAsk,
  resetJsCodeReview,
  setJsCodeChange,
} from '../entrypoints/app.content/firestore/jsQuery/review'
import { NO_EXPLAINS } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryRun } from '../entrypoints/app.content/firestore/jsQuery/runner'
import { MESSAGES } from '../utils/i18n/messages'

// **This is a regression test.** The last run included in a question to Gemini (2026-12-17, fixing from the code;
// firestore/jsQuery/lastRun.ts, review.ts). It is the spec of a new feature. It protects: **values of the result are
// not sent** (only the shape and counts; the keys of an object can be values too, so only their number, and table
// column names only if they are document fields or written in the code), document IDs and URLs in error text are
// masked, characters that make the console's markdown drop text are replaced (our own text in 9 languages has none
// either), and earlier requests are only those for code with the same text.

const KO = MESSAGES.ko.jsQuery
const CODE = "const snap = await db.collection('orders').get()\n\nreturn snap.data()"

function run(rest: Partial<JsQueryRun> = {}): JsQueryRun {
  return {
    id: 1,
    target: { projectId: 'p', databaseId: '(default)' },
    code: CODE,
    readOnly: true,
    status: 'done',
    startedAt: 0,
    endedAt: 10,
    reads: 1,
    readUnits: 0,
    writes: 0,
    hasUnknownWrites: false,
    sources: [],
    explains: NO_EXPLAINS,
    isEnterprise: null,
    retrying: null,
    logs: [],
    droppedLogs: 0,
    value: null,
    error: null,
    ...rest,
  }
}

const exception = (
  message: string,
  rest: Partial<Extract<JsQueryError, { kind: 'exception' }>> = {},
): JsQueryError => ({
  kind: 'exception',
  name: 'TypeError',
  message,
  code: null,
  line: 3,
  stack: '',
  indexUrl: null,
  ...rest,
})

const shape = (value: JsValue | null, code = CODE) => resultShape(value, code, KO)

describe('lastRunLines', () => {
  it('empty result: the earlier requests, the shape of the result, what was read', () => {
    const sources = [
      { path: 'specialties', kind: 'documents' as const, count: 0 },
      { path: 'specialties/{id}/workers', kind: 'aggregates' as const, count: 5 },
    ]

    expect(
      lastRunLines({ run: run({ value: {}, sources }), asks: ['전문별 작업자 수 분포', '이름순으로'], code: CODE }, KO),
    ).toEqual([
      '지난 실행(지금 코드를 고칠 때만 참고):',
      '앞의 요청: 전문별 작업자 수 분포 → 이름순으로',
      '결과: 빈 객체',
      '읽은 것: specialties 문서 0개, specialties/{id}/workers 집계 5번',
    ])
  })

  it('error: its name and text, with the line given as its text and not its number (the code in the question has no blank lines)', () => {
    expect(
      lastRunLines(
        { run: run({ status: 'error', error: exception('snap.data is not a function') }), asks: [], code: CODE },
        KO,
      ),
    ).toEqual([
      '지난 실행(지금 코드를 고칠 때만 참고):',
      '오류: TypeError: snap.data is not a function (return snap.data())',
    ])
  })

  it('places read: tells the number matching a condition from the total, and puts the ID in front for another database', () => {
    const sources = [
      { path: 'orders', kind: 'documents' as const, count: 0, filtered: true },
      { path: 'users', kind: 'documents' as const, count: 2, database: 'staging' },
    ]

    expect(lastRunLines({ run: run({ value: [], sources }), asks: [], code: CODE }, KO).at(-1)).toBe(
      `읽은 것: orders ${KO.sources.matching(0)}, staging/users 문서 2개`,
    )
    expect(KO.sources.matching(0)).not.toBe(KO.sources.documents(0))
  })

  it('failures outside the run use the same text as the screen, so there is no line with an empty name', () => {
    const failed = (error: JsQueryError) =>
      lastRunLines({ run: run({ status: 'error', error }), asks: [], code: CODE }, KO).at(-1)
    const google = (code: string) => failed({ kind: 'google', code, detail: '' })

    expect(failed({ kind: 'unsettled' })).toBe(`오류: ${KO.errors.unsettled}`)
    expect(failed({ kind: 'crashed', message: '' })).toBe(`오류: ${KO.errors.crashed}`)
    expect(google('google_api_project_unclaimed')).toBe(`오류: ${KO.errors.inactiveProject}`)
    expect(google('google_api_project_limit')).toBe(`오류: ${KO.errors.inactiveProject}`)
    expect(google('google_api_unreachable')).toBe(`오류: ${KO.errors.unreachable}`)
    expect(google('something_else')).toBe('오류: something_else')
    expect(failed({ kind: 'crashed', message: 'Error: Extension context invalidated.' })).toBe(
      `오류: ${KO.errors.outdated}`,
    )
    expect(
      failed({
        kind: 'exception',
        name: 'Error',
        message: '14 UNAVAILABLE: (NETWORK_ERROR) fetch failed',
        code: 'UNAVAILABLE',
        line: 1,
        stack: '',
        indexUrl: null,
      }),
    ).toBe(`오류: ${KO.errors.unreachable} (${CODE.split('\n')[0]})`)
  })

  it('also says so when the run was stopped or wrote something', () => {
    expect(lastRunLines({ run: run({ status: 'stopped', writes: 3 }), asks: [], code: CODE }, KO)).toEqual([
      '지난 실행(지금 코드를 고칠 때만 참고):',
      '결과: 중지됨',
      '쓴 문서: 3개',
    ])
    // If a pipeline failed while writing, the counted number is not everything.
    expect(
      lastRunLines({ run: run({ status: 'stopped', writes: 3, hasUnknownWrites: true }), asks: [], code: CODE }, KO),
    ).toEqual(['지난 실행(지금 코드를 고칠 때만 참고):', '결과: 중지됨', '쓰기 알 수 없음'])
  })

  it('only the earlier requests when this is not the code that ran (no run), and nothing when there are none either', () => {
    expect(lastRunLines({ run: null, asks: ['합계'], code: CODE }, KO)).toEqual(['앞의 요청: 합계'])
    expect(lastRunLines({ run: null, asks: [], code: CODE }, KO)).toEqual([])
    expect(lastRunLines({ run: run({ status: 'running' }), asks: [], code: CODE }, KO)).toEqual([])
  })

  it.each(Object.keys(MESSAGES) as (keyof typeof MESSAGES)[])(
    '%s: our own text has no characters the console would drop',
    (locale) => {
      const t = MESSAGES[locale].jsQuery
      const sources = [{ path: 'a', kind: 'documents' as const, count: 1 }]
      const lines = [
        ...lastRunLines({ run: run({ value: { a: 1 }, sources, writes: 1 }), asks: ['x'], code: CODE }, t),
        ...[null, '', 1, [], [1], {}].map((value) => resultShape(value, CODE, t)),
        ...lastRunLines({ run: run({ status: 'error', error: exception('x') }), asks: [], code: CODE }, t),
        t.gemini.prompt.change,
        t.gemini.prompt.selectedOnly,
        t.gemini.prompt.decline,
        t.gemini.prompt.selected,
        t.gemini.prompt.fixError,
      ]

      for (const line of lines) {
        expect(line).not.toMatch(/`|\]\(|<|&|\*\*|^\d+\. /)
        expect(line.trim()).not.toBe('')
      }
    },
  )
})

describe('resultShape', () => {
  it('does not send values, and gives only the number of keys for an object', () => {
    expect(shape({ 금속: 12, 목공: 3 })).toBe('객체, 키 2개(값은 number)')
    expect(shape('kim@example.com')).toBe('값 하나(string)')
    expect(shape(42)).toBe('값 하나(number)')
    expect(shape(['a', 1, null])).toBe('배열 3개(string|number|null)')
    expect(shape({})).toBe('빈 객체')
    expect(shape([])).toBe('빈 배열')
    expect(shape('')).toBe('빈 글')
  })

  it('table: column names of object rows only when they are written in the code', () => {
    const rows = [
      { day: '2026-12-01', count: 3, 'kim@example.com': 1 },
      { day: '2026-12-02', count: 4, 'kim@example.com': 2 },
    ]
    const line = shape(rows, 'return days.map(([day, count]) => ({ day, count, ...rest }))')

    expect(line).toBe('표 2줄 — day(string), count(number)')
    expect(shape(rows, 'return x')).toBe('표 2줄')
  })

  it('query result: field names and types of the documents, and 0 rows when there are none', () => {
    const doc = (id: string, data: { [key: string]: JsValue }): JsValue => ({
      $fx: 'document',
      id,
      path: `orders/${id}`,
      exists: true,
      data,
    })

    expect(shape({ $fx: 'querySnapshot', size: 1, docs: [doc('o1', { total: 5 })] })).toBe('표 1줄 — total(number)')
    expect(shape({ $fx: 'querySnapshot', size: 0, docs: [] })).toBe('표 0줄')
  })

  it('says so when there are only missing documents, so it does not read as a table without fields', () => {
    const missing = { $fx: 'document', id: 'typo', path: 'users/typo', exists: false, data: null } as unknown as JsValue

    expect(shape(missing)).toBe(`표 1줄 — ${KO.missingDocument}`)
    expect(shape([missing, missing])).toBe(`표 2줄 — ${KO.missingDocument}`)
  })

  it('a Map and a class instance give the number and types of their fields', () => {
    const map = (entries: [string, JsValue][]): JsValue => ({ $fx: 'map', entries })

    expect(shape(map([]))).toBe('빈 객체')
    expect(
      shape(
        map([
          ['kim', 1],
          ['lee', 2],
        ]),
      ),
    ).toBe('객체, 키 2개(값은 number)')
    expect(shape({ $fx: 'object', className: 'Order', value: { total: 5 } })).toBe('객체, 키 1개(값은 number)')
  })

  it('only the kind of a label, without the path in its parentheses', () => {
    const label = (text: string): JsValue => ({ $fx: 'label', text })

    expect(shape(label('Query(users/kim@a.com/orders)'))).toBe('값 하나(Query)')
    expect(shape(label('/kim@a.com/'))).toBe('값 하나(label)')
    expect(shape(label('https://a.com/?member=kim'))).toBe('값 하나(label)')
    expect(shape(label('member=kim'))).toBe('값 하나(label)')
  })
})

describe('isEmptyResult', () => {
  it.each([
    [{}, true],
    [[], true],
    [{ $fx: 'querySnapshot', size: 0, docs: [] }, true],
    [{ a: 1 }, false],
    [null, true],
    [{ $fx: 'undefined' }, true],
    [[{ $fx: 'undefined' }, null], true],
    [{ $fx: 'map', entries: [] }, true],
    [{ $fx: 'object', className: 'Object', value: {} }, true],
    [{ $fx: 'document', id: 'x', path: 'users/x', exists: false, data: null }, true],
    [[{ $fx: 'document', id: 'x', path: 'users/x', exists: false, data: null }], true],
    [{ $fx: 'document', id: 'x', path: 'users/x', exists: true, data: {} }, false],
    [{ $fx: 'map', entries: [['a', null]] }, false],
    [{ $fx: 'label', text: 'Query(users)' }, false],
    [{ $fx: 'date', iso: null }, false],
    [[0], false],
    [0, false],
    ['', false],
    [false, false],
  ] as [JsValue, boolean][])('%j → %s', (value, expected) => {
    expect(isEmptyResult(value)).toBe(expected)
  })
})

describe('errorText · plainForGemini', () => {
  it('masks IDs in document paths and URLs', () => {
    expect(
      errorText('bad name projects/p/databases/(default)/documents/users/kim@a.com/orders/o1 see https://x.y/z?a=1'),
    ).toBe('bad name users/{id}/orders/{id} see')
  })

  it.each([
    ['a space', 'kim min'],
    ['a quote', `kim's "a"`],
    ['parentheses and a comma', 'kim (a, b); c]'],
    ['a line break', 'kim\nmin'],
  ])("masks a document name at the end of Google's text whole, even when the ID contains %s", (_, id) => {
    const name = `projects/p/databases/(default)/documents/users/${id}`

    expect(errorText(`No document to update: ${name}`)).toBe('No document to update: users/{id}')
    expect(errorText(`5 NOT_FOUND: No document to update: ${name}/orders/o1`)).toBe(
      '5 NOT_FOUND: No document to update: users/{id}/orders/{id}',
    )
    expect(errorText(`6 ALREADY_EXISTS: Document already exists: ${name}`)).toBe(
      '6 ALREADY_EXISTS: Document already exists: users/{id}',
    )
  })

  it("also masks the ID in a short quoted path in the SDK's text, and leaves other quotes such as field names", () => {
    expect(
      errorText(
        'Value for argument "collectionPath" must point to a collection, but was "users/kim min (a)". Your path does not contain an odd number of components.',
      ),
    ).toBe(
      'Value for argument "collectionPath" must point to a collection, but was "users/{id}". Your path does not contain an odd number of components.',
    )
    expect(errorText('"projects/p/databases/(default)/documents/users/kim min" is bad')).toBe('"users/{id}" is bad')
    expect(errorText('"path" and/or "users/kim min" is bad')).toBe('"path" and/or "users/{id}" is bad')
  })

  it('replaces characters the console would drop as markdown and folds the text into one line', () => {
    expect(plainForGemini('a `b` <T>\n[x](y) & z')).toBe("a 'b' ‹T> [x] (y) ＆ z")
  })
})

describe('isCodeError', () => {
  it('only errors that code can fix, so not permissions, indexes or read-only', () => {
    expect(isCodeError(exception('x'))).toBe(true)
    expect(isCodeError({ kind: 'syntax', message: 'x', line: 1, column: 1 } as JsQueryError)).toBe(true)
    expect(isCodeError(exception('x', { code: 'PERMISSION_DENIED' }))).toBe(false)
    expect(isCodeError(exception('x', { indexUrl: 'https://console' }))).toBe(false)
    expect(isCodeError({ kind: 'readOnly' } as JsQueryError)).toBe(false)
    expect(isCodeError(null)).toBe(false)
  })

  it.each(['RESOURCE_EXHAUSTED', 'UNAVAILABLE', 'INTERNAL', 'ABORTED', 'UNKNOWN', 'CANCELLED', 'DEADLINE_EXCEEDED'])(
    '%s is not about the code',
    (code) => {
      expect(isCodeError(exception('x', { code }))).toBe(false)
    },
  )

  it('a missing document is about the code but a missing database is not, though both are NOT_FOUND', () => {
    expect(isCodeError(exception('No document to update: users/{id}', { code: 'NOT_FOUND' }))).toBe(true)
    expect(
      isCodeError(
        exception('5 NOT_FOUND: The database nope-db does not exist for project p Please visit …', {
          code: 'NOT_FOUND',
        }),
      ),
    ).toBe(false)
  })

  it('a promise that never settles (code missing an await) can be fixed', () => {
    expect(isCodeError({ kind: 'unsettled' })).toBe(true)
  })
})

describe('earlier requests and changes (review.ts)', () => {
  beforeEach(() => resetJsCodeReview())

  it('finds only the requests for code with the same text, so undoing to earlier code gives its requests', () => {
    rememberAsk('db', 'v1', 'totals', [])
    rememberAsk('db', 'v2', 'by name', asksOf('db', 'v1'))

    expect(asksOf('db', 'v2')).toEqual(['totals', 'by name'])
    expect(asksOf('db', 'v1')).toEqual(['totals'])
    expect(asksOf('db', 'v1 ')).toEqual([])
    expect(asksOf('other', 'v1')).toEqual([])
  })

  it('the first and the last ones when there are many requests', () => {
    rememberAsk('db', 'v', 'e', ['a', 'b', 'c', 'd'])

    expect(asksOf('db', 'v')).toEqual(['a', 'c', 'd', 'e'])
    expect(asksOf('db', 'v')).toHaveLength(MAX_ASKS)
  })

  it('clearing removes both', () => {
    rememberAsk('db', 'v', 'a', [])
    setJsCodeChange('db', { before: '', count: 1, isNew: false, isFix: false })
    resetJsCodeReview()

    expect(asksOf('db', 'v')).toEqual([])
    expect(readJsCodeChange('db')).toBeNull()
  })
})
