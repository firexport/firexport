import { describe, expect, it, vi } from 'vitest'
import {
  assertReadOnly,
  FETCH_CHUNK,
  parseFirestoreFetch,
  readFetchPart,
  refusedAnswer,
  sendFirestoreFetch,
} from '../entrypoints/background/google/firestoreFetch'

// The spec of stage 1 of scripts (2026-12-16): what the background's Firestore REST proxy (google/firestoreFetch.ts)
// lets out and what it blocks. The requests are built by an SDK running on top of user code, so their shape is not
// trusted. What is blocked throws before a token is obtained (google.message.test.ts checks this through messages).

const BASE = 'https://firestore.googleapis.com/v1/projects/firexport-test/databases/(default)/documents'
const ROOT = 'projects/firexport-test/databases/(default)'

function request(overrides: Record<string, unknown> = {}) {
  return { url: `${BASE}:runQuery`, method: 'POST', headers: {}, body: '{}', ...overrides }
}

function refusal(input: unknown): string {
  try {
    parseFirestoreFetch(input)
  } catch (e) {
    return String((e as Error).message)
  }

  return 'accepted'
}

describe('parseFirestoreFetch: the wall', () => {
  it('accepts the shape the SDK sends, decoding :443 and %28default%29', () => {
    const parsed = parseFirestoreFetch(
      request({
        url: 'https://firestore.googleapis.com:443/v1/projects/firexport-test/databases/%28default%29/documents:runQuery?$alt=json%3Benum-encoding=int',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-client': 'gl-web/x',
          'x-goog-request-params': `database=${encodeURIComponent(ROOT)}`,
          'google-cloud-resource-prefix': ROOT,
          Authorization: 'Bearer stolen',
          'x-goog-user-project': 'other',
          cookie: 'a=b',
        },
      }),
    )

    expect(parsed).toMatchObject({
      method: 'POST',
      projectId: 'firexport-test',
      databaseId: '(default)',
      rpc: 'runQuery',
    })
    expect(parsed.url.startsWith('https://firestore.googleapis.com/v1/')).toBe(true)
    // INFO: Only three headers are passed on, plus the content-type set by the background. Auth, billing project and
    // cookies sent by the Worker are dropped.
    expect(Object.keys(parsed.headers).sort()).toEqual([
      'content-type',
      'google-cloud-resource-prefix',
      'x-goog-api-client',
      'x-goog-request-params',
    ])
  })

  it('the background sets the content-type, overwriting application/json+protobuf from the Worker', () => {
    const post = parseFirestoreFetch(request({ headers: { 'Content-Type': 'application/json+protobuf' } }))
    const get = parseFirestoreFetch(
      request({
        url: `${BASE}/c/d`,
        method: 'GET',
        body: undefined,
        headers: { 'content-type': 'application/x-protobuf' },
      }),
    )

    expect(post.headers['content-type']).toBe('application/json')
    expect(get.headers).toEqual({})
  })

  it('accepts $alt and $prettyPrint added by gax, and query parameter names in a GET, which has no body', () => {
    expect(refusal(request({ url: `${BASE}:runQuery?$alt=json%3Benum-encoding=int&$prettyPrint=0` }))).toBe('accepted')
    expect(refusal(request({ url: `${BASE}/c/d?$alt=json&mask.fieldPaths=a`, method: 'GET', body: undefined }))).toBe(
      'accepted',
    )
  })

  it('sends the checked body: it is rewritten JSON, so a duplicate key becomes one and escapes are decoded', () => {
    const doubled = parseFirestoreFetch(
      request({ url: `${BASE}:commit`, body: `{"writes":[{"delete":"${ROOT}/documents/c/d"}],"writes":[]}` }),
    )
    const escaped = parseFirestoreFetch(
      request({
        url: `${BASE}:commit`,
        body: `{"writes":[{"delete":"${ROOT.replaceAll('/', '\\/')}\\/documents\\/c\\/d"}]}`,
      }),
    )

    expect(doubled.body).toBe('{"writes":[]}')
    expect(doubled.json).toEqual({ writes: [] })
    expect(escaped.body).toBe(`{"writes":[{"delete":"${ROOT}/documents/c/d"}]}`)
  })

  it('document paths and collection paths have no rpc', () => {
    expect(parseFirestoreFetch(request({ url: `${BASE}/c/d`, method: 'GET', body: undefined })).rpc).toBeNull()
    expect(parseFirestoreFetch(request({ url: `${BASE}/c`, method: 'GET', body: undefined })).rpc).toBeNull()
    expect(parseFirestoreFetch(request({ url: `${BASE}/c/d:listCollectionIds` })).rpc).toBe('listCollectionIds')
  })

  it.each([
    ['http', { url: BASE.replace('https:', 'http:') }, 'bad host'],
    ['another host', { url: BASE.replace('firestore.googleapis.com', 'evil.example') }, 'bad host'],
    ['a similar host', { url: BASE.replace('googleapis.com', 'googleapis.com.evil.example') }, 'bad host'],
    ['another port', { url: BASE.replace('googleapis.com', 'googleapis.com:8443') }, 'bad host'],
    ['user info', { url: BASE.replace('https://', 'https://u:p@') }, 'bad host'],
    ['fragment', { url: `${BASE}:runQuery#x` }, 'bad host'],
    ['not a URL', { url: 'not a url' }, 'bad url'],
    ['the index admin path', { url: `${BASE.replace('/documents', '/collectionGroups/c/indexes')}` }, 'bad path'],
    [
      'database administration',
      { url: 'https://firestore.googleapis.com/v1/projects/firexport-test/databases/(default)' },
      'bad path',
    ],
    ['v1beta1', { url: BASE.replace('/v1/', '/v1beta1/') }, 'bad path'],
    ['characters after /documents', { url: `${BASE}x:runQuery` }, 'bad path'],
    ['not the shape of a database', { url: BASE.replace('(default)', 'Bad_DB') }, 'bad database'],
    ['a / hidden in the project', { url: BASE.replace('firexport-test', 'a%2Fb') }, 'bad database'],
    ['the body format changed with $ct', { url: `${BASE}:runQuery?$ct=application/json%2Bprotobuf` }, 'bad query'],
    ['$ct hidden as %24ct', { url: `${BASE}:runQuery?%24ct=application/x-protobuf` }, 'bad query'],
    // The server also accepts body fields as query parameters, which slips past a check that looks only at the body.
    ['a body field sent as a query parameter', { url: `${BASE}:commit?writes.delete=x` }, 'bad query'],
    ['other system parameters', { url: `${BASE}:runQuery?$userProject=other` }, 'bad query'],
    // A name after a document path is not an RPC: the server creates a document in a collection called `b:commit`.
    [':commit after a document path', { url: `${BASE}/a/b:commit` }, 'bad path'],
    [':batchGet after a document path', { url: `${BASE}/a/b:batchGet` }, 'bad path'],
    [':beginTransaction after a collection path', { url: `${BASE}/a:beginTransaction` }, 'bad path'],
    ['PUT', { method: 'PUT' }, 'bad method'],
    ['a body that is not text', { body: { a: 1 } }, 'bad body'],
    ['a body that is too large', { body: 'x'.repeat(10 * 1024 * 1024 + 1) }, 'body too large'],
    ['a body that is not JSON', { body: '{' }, 'bad body'],
    ['an array body (json+protobuf shape)', { body: '[["x"]]' }, 'bad body'],
    ['a null body', { body: 'null' }, 'bad body'],
    ['a body that is a single string', { body: '"x"' }, 'bad body'],
    [
      'another database hidden with \\/',
      { body: '{"writes":[{"delete":"projects\\/other\\/databases\\/x\\/documents\\/c\\/d"}]}' },
      'names another database',
    ],
    [
      'another database hidden with \\u002f',
      {
        body: '{"writes":[{"delete":"projects\\u002fother\\u002fdatabases\\u002fx\\u002fdocuments\\u002fc\\u002fd"}]}',
      },
      'names another database',
    ],
    [
      'a body naming another database',
      { body: JSON.stringify({ writes: [{ delete: 'projects/firexport-test/databases/other/documents/c/d' }] }) },
      'names another database',
    ],
    [
      'a body naming another project',
      { body: JSON.stringify({ writes: [{ delete: 'projects/other/databases/(default)/documents/c/d' }] }) },
      'names another database',
    ],
    [
      'a routing header with another database',
      { headers: { 'x-goog-request-params': `database=${encodeURIComponent('projects/x/databases/y')}` } },
      'names another database',
    ],
    [
      'a resource header with another database',
      { headers: { 'google-cloud-resource-prefix': 'projects/x/databases/y' } },
      'names another database',
    ],
    [
      'a query with another database',
      {
        url: `${BASE}/c/d?transaction=projects%2Fx%2Fdatabases%2Fy%2Fdocuments`,
        method: 'GET',
        body: undefined,
      },
      'names another database',
    ],
  ])('rejects %s', (_, overrides, detail) => {
    expect(refusal(request(overrides))).toBe(`google_api_invalid_request: firestoreFetch: ${detail}`)
  })

  const FOREIGN = 'projects/other/databases/(default)'
  const DOC = `${ROOT}/documents/c/d`
  const foreignRef = { referenceValue: `${FOREIGN}/documents/users/u1` }
  const foreignText = { stringValue: `//firestore.googleapis.com/${FOREIGN}/documents/users/u1` }
  const write = (body: unknown) => ({ url: `${BASE}:commit`, body: JSON.stringify({ writes: [body] }) })
  const stages = (...list: unknown[]) => ({
    url: `${BASE}:executePipeline`,
    body: JSON.stringify({ structuredPipeline: { pipeline: { stages: list } } }),
  })
  const SOURCE = { name: 'collection', args: [{ referenceValue: '/c' }] }

  it.each<[string, Record<string, unknown>]>([
    ['a reference in a written field', write({ update: { name: DOC, fields: { owner: foreignRef } } })],
    ['text in a written field', write({ update: { name: DOC, fields: { resource: foreignText } } })],
    [
      'a reference inside maps and arrays',
      write({
        update: {
          name: DOC,
          fields: { a: { mapValue: { fields: { b: { arrayValue: { values: [foreignRef] } } } } } },
        },
      }),
    ],
    [
      'a value of arrayUnion',
      write({
        update: { name: DOC, fields: {} },
        updateTransforms: [{ fieldPath: 'a', appendMissingElements: { values: [foreignRef] } }],
      }),
    ],
    [
      'a value of transform',
      write({
        transform: {
          document: DOC,
          fieldTransforms: [{ fieldPath: 'a', removeAllFromArray: { values: [foreignRef] } }],
        },
      }),
    ],
    [
      'a field of a patched document (PATCH)',
      { url: `${BASE}/c/d`, method: 'PATCH', body: JSON.stringify({ fields: { a: foreignRef } }) },
    ],
    [
      'text in where',
      {
        body: JSON.stringify({
          structuredQuery: { where: { fieldFilter: { field: { fieldPath: 'r' }, op: 'EQUAL', value: foreignText } } },
        }),
      },
    ],
    ['text compared by a pipeline', stages(SOURCE, { name: 'where', args: [foreignText] })],
    [
      'a pipeline on a collection path starting with `projects`',
      stages({ name: 'collection', args: [{ referenceValue: '/projects/x/databases/y/t' }] }),
    ],
    ['a document in a collection called `projects`', write({ delete: `${ROOT}/documents/projects/x/databases/y` })],
    [
      'a name in a field mask',
      { url: `${BASE}/c/d?mask.fieldPaths=%60projects/x/databases/y%60`, method: 'GET', body: undefined },
    ],
  ])('sends the request even if %s names another database, because a value is not a destination', (_, overrides) => {
    expect(refusal(request(overrides))).toBe('accepted')
  })

  it.each<[string, Record<string, unknown>]>([
    ['the name of an updated document', write({ update: { name: `${FOREIGN}/documents/c/d`, fields: {} } })],
    ['verify', write({ verify: `${FOREIGN}/documents/c/d` })],
    ['the document of transform', write({ transform: { document: `${FOREIGN}/documents/c/d`, fieldTransforms: [] } })],
    [
      'writes that is not an array',
      { url: `${BASE}:commit`, body: JSON.stringify({ writes: { delete: `${FOREIGN}/documents/c/d` } }) },
    ],
    [
      'the second write',
      {
        url: `${BASE}:batchWrite`,
        body: JSON.stringify({ writes: [{ delete: DOC }, { delete: `${FOREIGN}/documents/c/d` }] }),
      },
    ],
    [
      'the documents to read',
      { url: `${BASE}:batchGet`, body: JSON.stringify({ documents: [DOC, `${FOREIGN}/documents/c/d`] }) },
    ],
    ['database', { url: `${BASE}:commit`, body: JSON.stringify({ database: FOREIGN }) }],
    ['parent', { body: JSON.stringify({ parent: `${FOREIGN}/documents` }) }],
    [
      'the name of a patched document (PATCH)',
      { url: `${BASE}/c/d`, method: 'PATCH', body: JSON.stringify({ name: `${FOREIGN}/documents/c/d` }) },
    ],
    ['fields outside a write', { body: JSON.stringify({ fields: { a: foreignRef } }) }],
    ['the collection of a pipeline', stages({ name: 'collection', args: [foreignRef] })],
    [
      'the collection of a pipeline written as text',
      stages({ name: 'collection', args: [{ stringValue: `${FOREIGN}/documents/c` }] }),
    ],
    [
      'the collection of a subpipeline',
      stages(SOURCE, {
        name: 'union',
        args: [{ pipelineValue: { stages: [{ name: 'documents', args: [foreignRef] }] } }],
      }),
    ],
  ])('rejects when %s is in another database', (_, overrides) => {
    expect(refusal(request(overrides))).toBe('google_api_invalid_request: firestoreFetch: names another database')
  })

  it('answers the two fixable refusals with a Google 400, but not the others', () => {
    const answerTo = (overrides: Record<string, unknown>) => {
      try {
        parseFirestoreFetch(request(overrides))
      } catch (e) {
        return refusedAnswer(e)
      }

      throw new Error('accepted')
    }

    expect(answerTo({ body: 'x'.repeat(10 * 1024 * 1024 + 1) })).toEqual({
      status: 400,
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        error: {
          code: 400,
          message: 'Request payload size exceeds the limit: 10485760 bytes.',
          status: 'INVALID_ARGUMENT',
        },
      }),
      parts: 1,
    })
    expect(JSON.parse(answerTo(write({ delete: `${FOREIGN}/documents/c/d` }))?.body ?? '').error).toEqual({
      code: 400,
      message: `The request names another database: ${FOREIGN}`,
      status: 'INVALID_ARGUMENT',
    })
    expect(answerTo({ url: BASE.replace('firestore.googleapis.com', 'evil.example') })).toBeNull()
    expect(answerTo({ body: '{' })).toBeNull()
    expect(answerTo({ headers: { 'google-cloud-resource-prefix': FOREIGN } })).toBeNull()
    expect(refusedAnswer(new Error('x'))).toBeNull()
  })

  it('throws on missing input too', () => {
    expect(refusal(undefined)).toBe('google_api_invalid_request: firestoreFetch: bad url')
    expect(refusal(null)).toBe('google_api_invalid_request: firestoreFetch: bad url')
  })
})

/** An executePipeline body where only the stage names differ (the shape of `_toProto` of the SDK's stages). */
function pipelineBody(names: string[]): string {
  return JSON.stringify({ structuredPipeline: { pipeline: { stages: names.map((name) => ({ name, args: [] })) } } })
}

/** A body carrying a subpipeline (`pipelineValue`) as an argument of `union`. */
function nestedPipelineBody(inner: string[]): string {
  return JSON.stringify({
    structuredPipeline: {
      pipeline: {
        stages: [
          { name: 'collection', args: [{ referenceValue: '/c' }] },
          { name: 'union', args: [{ pipelineValue: { stages: inner.map((name) => ({ name, args: [] })) } }] },
        ],
      },
    },
  })
}

describe('assertReadOnly: allowlist of a read-only run', () => {
  const readOnly = (overrides: Record<string, unknown>) => {
    try {
      assertReadOnly(parseFirestoreFetch(request(overrides)))
      return 'ok'
    } catch (e) {
      return String((e as Error).message)
    }
  }

  it.each([
    ['document GET', { url: `${BASE}/c/d`, method: 'GET', body: undefined }],
    ['collection GET', { url: `${BASE}/c`, method: 'GET', body: undefined }],
    ['runQuery', { url: `${BASE}:runQuery` }],
    ['subcollection runQuery', { url: `${BASE}/c/d:runQuery` }],
    ['runAggregationQuery', { url: `${BASE}:runAggregationQuery` }],
    ['batchGet', { url: `${BASE}:batchGet` }],
    ['listCollectionIds', { url: `${BASE}:listCollectionIds` }],
    ['partitionQuery', { url: `${BASE}:partitionQuery` }],
    [
      'executePipeline with reading stages only',
      { url: `${BASE}:executePipeline`, body: pipelineBody(['collection', 'where', 'sort', 'limit', 'aggregate']) },
    ],
    [
      'executePipeline whose subpipeline also only reads',
      { url: `${BASE}:executePipeline`, body: nestedPipelineBody(['collection', 'where']) },
    ],
    [
      'executePipeline comparing a field called `stages`',
      {
        url: `${BASE}:executePipeline`,
        body: JSON.stringify({
          structuredPipeline: {
            pipeline: {
              stages: [
                { name: 'collection', args: [{ referenceValue: '/c' }] },
                { name: 'where', args: [{ mapValue: { fields: { stages: { arrayValue: { values: [] } } } } }] },
              ],
            },
          },
        }),
      },
    ],
    ['beginTransaction', { url: `${BASE}:beginTransaction` }],
    ['rollback', { url: `${BASE}:rollback` }],
    ['commit without writes', { url: `${BASE}:commit`, body: JSON.stringify({ transaction: 'dHg=' }) }],
    ['commit with empty writes', { url: `${BASE}:commit`, body: JSON.stringify({ writes: [], transaction: 'dHg=' }) }],
  ])('sends %s', (_, overrides) => {
    expect(readOnly(overrides)).toBe('ok')
  })

  it.each<[string, Record<string, unknown>, string]>([
    [
      'commit with writes',
      { url: `${BASE}:commit`, body: JSON.stringify({ writes: [{ delete: `${ROOT}/documents/c/d` }] }) },
      'commit',
    ],
    ['commit whose writes is not an array', { url: `${BASE}:commit`, body: JSON.stringify({ writes: {} }) }, 'commit'],
    [
      'duplicate key: commit whose later writes has a write',
      { url: `${BASE}:commit`, body: `{"writes":[],"writes":[{"delete":"${ROOT}/documents/c/d"}]}` },
      'commit',
    ],
    ...['delete', 'update', 'insert', 'upsert'].map((name): [string, Record<string, unknown>, string] => [
      `executePipeline with a ${name} stage`,
      { url: `${BASE}:executePipeline`, body: pipelineBody(['collection', 'where', name]) },
      'executePipeline',
    ]),
    [
      'an unknown stage sent with rawStage',
      { url: `${BASE}:executePipeline`, body: pipelineBody(['collection', 'something_new']) },
      'executePipeline',
    ],
    [
      'delete inside a subpipeline',
      { url: `${BASE}:executePipeline`, body: nestedPipelineBody(['collection', 'delete']) },
      'executePipeline',
    ],
    [
      'delete in a pipeline written in snake_case',
      {
        url: `${BASE}:executePipeline`,
        body: JSON.stringify({
          structured_pipeline: { pipeline: { stages: [{ name: 'collection' }, { name: 'delete' }] } },
        }),
      },
      'executePipeline',
    ],
    ['executePipeline without stages', { url: `${BASE}:executePipeline` }, 'executePipeline'],
    [
      'executePipeline with a single stage not put in an array',
      {
        url: `${BASE}:executePipeline`,
        body: JSON.stringify({ structuredPipeline: { pipeline: { stages: { name: 'delete' } } } }),
      },
      'executePipeline',
    ],
    [
      'a stage of a subpipeline that is not in an array',
      {
        url: `${BASE}:executePipeline`,
        body: JSON.stringify({
          structuredPipeline: {
            pipeline: {
              stages: [
                { name: 'collection', args: [] },
                { name: 'union', args: [{ pipelineValue: { stages: { name: 'delete' } } }] },
              ],
            },
          },
        }),
      },
      'executePipeline',
    ],
    [
      'delete in a subpipeline hidden inside a map of the user',
      {
        url: `${BASE}:executePipeline`,
        body: JSON.stringify({
          structuredPipeline: {
            pipeline: {
              stages: [
                { name: 'collection', args: [] },
                {
                  name: 'where',
                  args: [{ mapValue: { fields: { stages: { pipelineValue: { stages: [{ name: 'delete' }] } } } } }],
                },
              ],
            },
          },
        }),
      },
      'executePipeline',
    ],
    [
      'a stage without a name',
      { url: `${BASE}:executePipeline`, body: JSON.stringify({ structuredPipeline: { pipeline: { stages: [{}] } } }) },
      'executePipeline',
    ],
    ['batchWrite', { url: `${BASE}:batchWrite` }, 'batchWrite'],
    ['POST that creates a document', { url: `${BASE}/c` }, 'POST'],
    ['PATCH', { url: `${BASE}/c/d`, method: 'PATCH' }, 'PATCH'],
    ['DELETE', { url: `${BASE}/c/d`, method: 'DELETE', body: undefined }, 'DELETE'],
    ['an unknown rpc', { url: `${BASE}:somethingNew` }, 'somethingNew'],
    [
      'PATCH named like a reading rpc such as listCollectionIds, but not a GET',
      { url: `${BASE}:runQuery`, method: 'PATCH' },
      'runQuery',
    ],
  ])('%s gives google_api_read_only', (_, overrides, detail) => {
    expect(readOnly(overrides)).toBe(`google_api_read_only: ${detail}`)
  })
})

describe('splitting large responses', () => {
  it('sends it at once without a key when below the chunk size', async () => {
    vi.stubGlobal(
      'fetch',
      async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }),
    )

    expect(await sendFirestoreFetch(parseFirestoreFetch(request()), 'token')).toEqual({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '[]',
      parts: 1,
    })
  })

  it('gives the first chunk and a key when large, hands out the rest in order, and deletes it once the last is taken', async () => {
    const body = `${'a'.repeat(FETCH_CHUNK)}${'b'.repeat(FETCH_CHUNK)}ccc`

    vi.stubGlobal('fetch', async () => new Response(body, { status: 200 }))

    const response = await sendFirestoreFetch(parseFirestoreFetch(request()), 'token')

    expect(response.parts).toBe(3)
    expect(response.body).toBe('a'.repeat(FETCH_CHUNK))
    expect(readFetchPart(response.partsKey, 2)).toBe('b'.repeat(FETCH_CHUNK))
    expect(readFetchPart(response.partsKey, 3)).toBe('ccc')
    expect(() => readFetchPart(response.partsKey, 3)).toThrow('no such part')
  })

  it('throws on a wrong key or number', () => {
    expect(() => readFetchPart('nope', 2)).toThrow('no such part')
    expect(() => readFetchPart(undefined, 2)).toThrow('no such part')
    expect(() => readFetchPart('nope', 1.5)).toThrow('no such part')
  })

  it('the token goes only in Authorization, overwriting what the Worker sent', async () => {
    const calls: RequestInit[] = []

    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      calls.push(init)
      return new Response('{}', { status: 403 })
    })

    const response = await sendFirestoreFetch(
      parseFirestoreFetch(request({ headers: { authorization: 'Bearer worker' } })),
      'real',
    )

    expect(response.status).toBe(403)
    expect(new Headers(calls[0]?.headers).get('authorization')).toBe('Bearer real')
  })

  it('a network failure is NETWORK_ERROR', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })

    await expect(sendFirestoreFetch(parseFirestoreFetch(request()), 'token')).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    })
  })

  it('a connection cut while receiving the body is also NETWORK_ERROR, so the SDK reads again', async () => {
    vi.stubGlobal('fetch', async () => ({
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw new TypeError('network error')
      },
    }))

    await expect(sendFirestoreFetch(parseFirestoreFetch(request()), 'token')).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    })
  })
})

describe('a streaming response that failed midway', () => {
  const answer = async (body: string, overrides: Record<string, unknown> = {}) => {
    vi.stubGlobal('fetch', async () => new Response(body, { status: 200 }))

    return await sendFirestoreFetch(parseFirestoreFetch(request(overrides)), 'token')
  }
  const documents = JSON.stringify([{ document: { name: 'a' } }, { document: { name: 'b' } }]).slice(0, -1)
  const error = { code: 503, message: 'The service is currently unavailable.', status: 'UNAVAILABLE' }

  it('answers with the status of the error when the last element of a 200 is one, so the documents before it do not pass for a complete result', async () => {
    expect(await answer(`${documents},\n${JSON.stringify({ error }, null, 2)}\n]\n`)).toEqual({
      status: 503,
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify([{ error }]),
      parts: 1,
    })
    expect(await answer(`[${JSON.stringify({ error: { message: 'x' } })}]`)).toMatchObject({ status: 500 })
  })

  it.each([
    ['between elements', documents],
    ['inside a string value', '[{"document":{"name":"a'],
    ['inside a string value with brackets', '[{"document":{"name":"a]}]'],
    ['at an escape', '[{"document":{"name":"a\\'],
    ['at the opening bracket', '['],
  ])('an array cut off %s is a network failure', async (_, body) => {
    await expect(answer(body)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  })

  it.each([
    [
      'a string value that looks like an error',
      `[${JSON.stringify({ document: { fields: { a: { stringValue: '{"error":{"code":500}}]' } } } })}]`,
    ],
    ['a string value ending in a quote and a backslash', `[${JSON.stringify({ document: { name: 'a"\\' } })}]`],
    ['a field called `error`', `[${JSON.stringify({ document: { fields: { error: { stringValue: 'x' } } } })}]`],
    ['an empty array', '[]'],
    ['an empty body', ''],
  ])('%s passes as is', async (_, body) => {
    expect(await answer(body)).toMatchObject({ status: 200, body })
  })

  it('does not look at RPCs that do not stream or at documents', async () => {
    expect(await answer('[', { url: `${BASE}:commit` })).toMatchObject({ status: 200, body: '[' })
    expect(await answer('[', { url: `${BASE}/c/d`, method: 'GET', body: undefined })).toMatchObject({ status: 200 })
  })
})
