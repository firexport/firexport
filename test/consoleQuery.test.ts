import { describe, expect, it } from 'vitest'
import { maskQueryInUrl, maskQueryText, parseQuery, readConsoleDatabase } from '../utils/consoleQuery'

// **This is a regression test.** It asserts the URL grammar of the console's query builder (utils/consoleQuery.ts). It
// was created with the query history of 2026-09-24; when that feature was removed on 2026-10-23, only the parser stayed
// and its tests moved here (before that they were the first describe of test/queryHistory.test.ts).
//
// The grammar of the string that the console writes into `query` of the URL comes not from the console's documentation
// but from **observation**: 12 months of export.query in Mixpanel (1,001 unique values). The shapes in that sample
// (LIM, WH, ORD, COU, ARR values, the base64url of KEY, `|` inside values) are pinned as they were. It also guards that
// an unknown shape falls back to null instead of throwing: the COUNT check in useApp.tsx reads that null as "not a
// COUNT".

const BASE = 'https://console.firebase.google.com/u/1/project/demo/firestore/databases/-default-/data/~2Fusers'

describe('parseQuery: the query string of the console', () => {
  it('a single limit', () => {
    expect(parseQuery('1|LIM|3/100')).toEqual([{ kind: 'limit', value: '100' }])
  })

  it('limit, WHERE and sort, with string values in quotes', () => {
    expect(parseQuery('3|LIM|3/100|WH|1|8/f_string|EQ|STR|3/all|ORD|4/f_ts|DESC')).toEqual([
      { kind: 'limit', value: '100' },
      { kind: 'where', field: 'f_string', op: 'EQ', value: '"all"' },
      { kind: 'orderBy', field: 'f_ts', direction: 'DESC' },
    ])
  })

  it('several WHERE clauses and four types: NUM, BL and TS as they are, NULL as null', () => {
    expect(
      parseQuery(
        '5|WH|1|1/n|GTE|NUM|1/0|WH|1|1/b|EQ|BL|4/true|WH|1|1/t|LT|TS|24/2026-01-01T00:00:00.000Z|WH|1|1/z|EQ|NULL|0/|COU',
      ),
    ).toEqual([
      { kind: 'where', field: 'n', op: 'GTE', value: '0' },
      { kind: 'where', field: 'b', op: 'EQ', value: 'true' },
      { kind: 'where', field: 't', op: 'LT', value: '2026-01-01T00:00:00.000Z' },
      { kind: 'where', field: 'z', op: 'EQ', value: 'null' },
      { kind: 'count' },
    ])
  })

  it('an array value of in: the count after ARR, then that many types and values', () => {
    expect(
      parseQuery('2|LIM|3/100|WH|1|9/orderCode|IN|ARR|3|STR|11/10000000001|STR|12/100000000002|STR|12/100000000003'),
    ).toEqual([
      { kind: 'limit', value: '100' },
      { kind: 'where', field: 'orderCode', op: 'IN', value: '["10000000001", "100000000002", "100000000003"]' },
    ])
  })

  it('KEY is the base64url of a document ID, decoded and quoted, with `.` as the padding', () => {
    expect(parseQuery('1|WH|1|8/__name__|EQ|KEY|48/MDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAx')).toEqual([
      { kind: 'where', field: '__name__', op: 'EQ', value: '"00000000-0000-4000-8000-000000000001"' },
    ])
    expect(parseQuery('1|WH|1|8/__name__|EQ|KEY|28/ZXhhbXBsZURvY0lkMDAwMDAwMDE.')).toEqual([
      { kind: 'where', field: '__name__', op: 'EQ', value: '"exampleDocId00000001"' },
    ])
  })

  it('a KEY that cannot be decoded stays as it is', () => {
    expect(parseQuery('1|WH|1|8/__name__|EQ|KEY|3/!!!')).toEqual([
      { kind: 'where', field: '__name__', op: 'EQ', value: '!!!' },
    ])
  })

  it('the length protects | and / inside a value', () => {
    expect(parseQuery('1|WH|1|4/name|EQ|STR|5/a|b/c')).toEqual([
      { kind: 'where', field: 'name', op: 'EQ', value: '"a|b/c"' },
    ])
  })

  it('a query with only count', () => {
    expect(parseQuery('1|COU')).toEqual([{ kind: 'count' }])
  })

  it('keeps the code of an unknown operator or type instead of throwing', () => {
    expect(parseQuery('1|WH|1|1/f|ZZ|QQ|2/hi')).toEqual([{ kind: 'where', field: 'f', op: 'ZZ', value: 'hi' }])
  })

  it.each([
    ['starts with text', 'abc'],
    ['wrong number of clauses', '2|LIM|3/100'],
    ['unknown clause', '1|FOO|3/100'],
    ['length greater than the remaining text', '1|LIM|9/100'],
    ['no separator after the length', '1|LIM|3/100x'],
    ['WHERE cut off in the middle', '1|WH|1|4/name|EQ'],
    ['array count is not a number', '1|WH|1|1/f|IN|ARR|x|STR|1/a'],
  ])('null when the shape does not match: %s', (_label, query) => {
    expect(parseQuery(query)).toBeNull()
  })
})

describe('readConsoleDatabase: project and database of a console URL', () => {
  it('turns -default- into (default)', () => {
    expect(readConsoleDatabase(new URL(BASE))).toEqual({ project: 'demo', database: '(default)' })
  })

  it('keeps the name of a named database', () => {
    expect(
      readConsoleDatabase(
        new URL('https://console.firebase.google.com/project/demo/firestore/databases/enter-mongo/data/~2Fusers'),
      ),
    ).toEqual({ project: 'demo', database: 'enter-mongo' })
  })

  it('null without a project or database segment', () => {
    expect(readConsoleDatabase(new URL('https://console.firebase.google.com/project/demo/overview'))).toBeNull()
  })
})

describe('maskQueryText: the query without its filter values', () => {
  const masked = (query: string) => ({ query, unread: false })

  it('masks the value and keeps the clauses, the field, the operator, the type, the limit and the length', () => {
    expect(maskQueryText('2|LIM|3/100|WH|1|5/email|EQ|STR|20/jane.doe@example.com')).toEqual(
      masked('2|LIM|3/100|WH|1|5/email|EQ|STR|20/xxxx.xxx@xxxxxxx.xxx'),
    )
  })

  it.each([
    ['only a limit', '1|LIM|3/100'],
    ['only a count', '1|COU'],
    ['a sort', '2|LIM|3/100|ORD|9/createdAt|DESC'],
    ['null has no value', '1|WH|1|1/z|EQ|NULL|0/'],
    ['an empty string', '1|WH|1|1/s|EQ|STR|0/'],
    ['only punctuation and spaces', '1|WH|1|1/s|EQ|STR|6/ -/|_.'],
    ['no query', ''],
  ])('has nothing to mask: %s', (_label, query) => {
    expect(maskQueryText(query)).toEqual(masked(query))
  })

  it('every value type: numbers, booleans, timestamps and the base64url of a document ID', () => {
    expect(
      maskQueryText(
        '5|WH|1|1/n|GTE|NUM|5/-12.5|WH|1|1/b|EQ|BL|4/true|WH|1|1/t|LT|TS|24/2026-01-01T00:00:00.000Z|WH|1|8/__name__|EQ|KEY|28/ZXhhbXBsZURvY0lkMDAwMDAwMDE.|COU',
      ),
    ).toEqual(
      masked(
        '5|WH|1|1/n|GTE|NUM|5/-00.0|WH|1|1/b|EQ|BL|4/xxxx|WH|1|1/t|LT|TS|24/0000-00-00x00:00:00.000x|WH|1|8/__name__|EQ|KEY|28/xxxxxxxxxx0xxxxxxxxxxxxxxxx.|COU'.replace(
          'xxxxxxxxxx0xxxxxxxxxxxxxxxx.',
          'ZXhhbXBsZURvY0lkMDAwMDAwMDE.'.replace(/[A-Za-z]/g, 'x').replace(/\d/g, '0'),
        ),
      ),
    )
  })

  it.each([
    ['Korean', '홍길동 010-1234', 'xxx 000-0000'],
    ['Korean typed as separate letters (NFD)', '한글'.normalize('NFD'), 'xxxxxx'],
    ['Japanese and Chinese', '田中さん 王', 'xxxx x'],
    ['Arabic letters and digits', 'علي ٣٤', 'xxx 00'],
    ['Hindi with combining marks', 'हिन्दी', 'xxxxxx'],
    ['accents, precomposed and combining', 'José Jose\u0301', 'xxxx xxxxx'],
    ['letters outside the BMP keep the length', '𝒜b𠮷', 'xxxxx'],
    ['other numbers', '½Ⅷ²', '000'],
    ['half of a pair', 'a\ud83d', 'xx'],
    ['letters that Unicode files under symbols', 'Ⓙⓐ⒜㉮㈜⠚', 'xxxxxx'],
    ['radicals from text copied out of a PDF', '⾦⼤⼭', 'xxx'],
    ['squared letters', '🄹🄰', 'xxxx'],
    ['emoji and symbols stay', '🔥 $5+™€🇰🇷', '🔥 $0+™€🇰🇷'],
  ])('letters and digits of every language: %s', (_label, value, expected) => {
    expect(expected).toHaveLength(value.length)
    expect(maskQueryText(`1|WH|1|1/s|EQ|STR|${value.length}/${value}`)).toEqual(
      masked(`1|WH|1|1/s|EQ|STR|${value.length}/${expected}`),
    )
  })

  it('an array is masked value by value, and the length protects | and / inside a value', () => {
    expect(maskQueryText('3|LIM|2/50|WH|1|4/tags|IN|ARR|3|STR|5/a|b/c|NUM|2/42|STR|0/|ORD|4/tags|ASC')).toEqual(
      masked('3|LIM|2/50|WH|1|4/tags|IN|ARR|3|STR|5/x|x/x|NUM|2/00|STR|0/|ORD|4/tags|ASC'),
    )
  })

  it('a value that looks like clauses is masked as a value', () => {
    const value = '1|WH|1|5/email|EQ|STR|4/jane'

    expect(maskQueryText(`1|WH|1|1/s|EQ|STR|${value.length}/${value}`)).toEqual(
      masked(`1|WH|1|1/s|EQ|STR|${value.length}/0|xx|0|0/xxxxx|xx|xxx|0/xxxx`),
    )
  })

  describe('with % in a value or a field, the text is encoded once more', () => {
    const plain = '2|WH|1|3/a%b|EQ|STR|8/50% Jane|ORD|3/a%b|ASC'
    const expected = '2|WH|1|3/a%b|EQ|STR|8/00% xxxx|ORD|3/a%b|ASC'

    it('all of it encoded: decoded, masked and encoded the same way', () => {
      expect(maskQueryText(encodeURIComponent(plain))).toEqual(masked(encodeURIComponent(expected)))
    })

    it('only % escaped, as our quick queries write it', () => {
      expect(maskQueryText(plain.replace(/%/g, '%25'))).toEqual(masked(expected.replace(/%/g, '%25')))
    })

    it('not encoded although it has a %: read as it is', () => {
      expect(maskQueryText(plain)).toEqual(masked(expected))
      // `%41` decodes to `A`, and then the length does not match.
      expect(maskQueryText('1|WH|1|1/s|EQ|STR|7/%41Jane')).toEqual(masked('1|WH|1|1/s|EQ|STR|7/%00xxxx'))
    })
  })

  it.each([
    ['not a query', 'where email == jane', ''],
    ['only digits, which could be a value', '01012345678', ''],
    ['digits and then no clause', '01012345678|jane', ''],
    ['an unknown clause', '2|LIM|3/100|NEW|4/jane', '2|LIM|3/100'],
    ['an unknown operator, which could be a value', '1|WH|1|5/email|jane|STR|1/a', '1|WH|1|5/email'],
    ['an unknown value type, which could be a value', '1|WH|1|5/email|EQ|jane|1/a', '1|WH|1|5/email|EQ'],
    ['an unknown token after WH', '1|WH|jane|5/email|EQ|STR|1/a', '1|WH'],
    ['an unknown direction', '1|ORD|5/email|jane', '1|ORD|5/email'],
    ['a limit that is not a number', '1|LIM|4/jane', '1|LIM'],
    ['a length that is too long', '1|WH|1|5/email|EQ|STR|90/jane', '1|WH|1|5/email|EQ'],
    [
      'a length that is too short: the rest of the value is not a clause',
      '1|WH|1|5/email|EQ|STR|2/jane',
      '1|WH|1|5/email|EQ',
    ],
    ['a value with a length cut inside: the rest is dropped', '1|WH|1|1/s|EQ|STR|2/ja|ne@x', '1|WH|1|1/s|EQ|STR|2/xx'],
    ['an array that ends early', '1|WH|1|1/s|IN|ARR|3|STR|4/jane', '1|WH|1|1/s|IN|ARR|3|STR|4/xxxx'],
    ['an array count that is not a number', '1|WH|1|1/s|IN|ARR|jane', '1|WH|1|1/s|IN'],
    ['fewer clauses than the count', '3|LIM|3/100|COU', '3|LIM|3/100|COU'],
  ])('what cannot be read is cut there and marked: %s', (_label, query, expected) => {
    expect(maskQueryText(query)).toEqual({ query: expected, unread: true })
  })

  it('what it reads, parseQuery reads as the same clauses', () => {
    const query = '4|LIM|3/100|WH|1|4/tags|NIN|ARR|2|STR|1/x|STR|3/y|z|WH|1|1/n|LTE|NUM|1/7|ORD|1/n|DESC'
    const shape = (text: string) =>
      parseQuery(text)?.map((clause) => (clause.kind === 'where' ? { ...clause, value: '' } : clause))

    expect(maskQueryText(query).unread).toBe(false)
    expect(shape(maskQueryText(query).query)).toEqual(shape(query))
  })
})

describe('maskQueryInUrl: only the query parameter is written again', () => {
  const QUERY = '1|WH|1|4/name|EQ|STR|8/Jane Doe'
  const MASKED = '1|WH|1|4/name|EQ|STR|8/xxxx xxx'

  it('keeps the other parameters, their encoding and their order', () => {
    const url = (query: string) =>
      `${BASE}?view=query-view&scopeName=/users%2Fa+b&query=${query}&x=%7e&empty=&flag#frag=1`

    expect(maskQueryInUrl(url(encodeURIComponent(QUERY)))).toEqual({
      url: url(encodeURIComponent(MASKED)),
      unread: false,
    })
    // A space can also be a +, and the name itself can be encoded.
    expect(maskQueryInUrl(url('1|WH|1|4/name|EQ|STR|8/Jane+Doe')).url).toBe(url(encodeURIComponent(MASKED)))
    expect(maskQueryInUrl(`${BASE}?qu%65ry=${encodeURIComponent(QUERY)}`).url).toBe(
      `${BASE}?query=${encodeURIComponent(MASKED)}`,
    )
  })

  it('masks a query that was encoded once more', () => {
    const wrapped = (query: string) => `${BASE}?query=${encodeURIComponent(encodeURIComponent(query))}`

    expect(maskQueryInUrl(wrapped('1|WH|1|1/s|EQ|STR|8/50% Jane'))).toEqual({
      url: wrapped('1|WH|1|1/s|EQ|STR|8/00% xxxx'),
      unread: false,
    })
  })

  it('every query parameter, if there is more than one', () => {
    expect(maskQueryInUrl(`${BASE}?query=${encodeURIComponent(QUERY)}&query=jane`)).toEqual({
      url: `${BASE}?query=${encodeURIComponent(MASKED)}&query=`,
      unread: true,
    })
  })

  it.each([
    ['no search', BASE],
    ['no query', `${BASE}?view=panel-view&scopeType=collection`],
    ['a query without values', `${BASE}?query=1|LIM|3/100&scopeName=%2Fusers`],
    ['another parameter that ends with query', `${BASE}?subquery=jane`],
    ['an empty query', `${BASE}?query=`],
  ])('leaves the URL as it is: %s', (_label, url) => {
    expect(maskQueryInUrl(url)).toEqual({ url, unread: false })
  })
})
