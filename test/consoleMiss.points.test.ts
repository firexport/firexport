/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// This is a regression test. It asserts that the primary points of the console change detection (2026-12-21,
// docs/console-change-alerts.md) pass something to the background **only when it is certainly off**, and that they pass
// nothing for normal responses (0 rows, an empty result, measured fixtures). The very first report is an alert, so one
// false report is one alert.

const RUN_QUERY_TEXT: string = JSON.parse(
  readFileSync(resolve(process.cwd(), 'test/fixtures/run-query/bigcoll.json'), 'utf8'),
).runQuery[0].text

const DATABASE = 'projects/firexport-test/databases/fx-enterprise'

let sent: { point: string; shape?: string; edition?: string; lang?: string }[]

beforeEach(() => {
  sent = []
  vi.resetModules()
  vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation((async (message: any) => {
    if (message?.type === 'reportConsoleMiss') {
      sent.push(message.data)
    }

    return { data: null, error: null }
  }) as any)
  document.documentElement.lang = 'ko'
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function content() {
  const { saveConsoleMiss } = await import('../entrypoints/app.content/consoleMiss')
  const { saveFirestorePipelineRun } = await import('../entrypoints/app.content/firestore/pipeline')
  const { saveFirestoreRunQuery } = await import('../entrypoints/app.content/firestore/runQuery')
  const { saveFirestoreDocumentList } = await import('../entrypoints/app.content/firestore/documentList')
  const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')

  return {
    saveConsoleMiss,
    saveFirestorePipelineRun,
    saveFirestoreRunQuery,
    saveFirestoreDocumentList,
    saveFirestoreData,
  }
}

function points(): string[] {
  return sent.map((data) => data.point)
}

describe('pipeline (Enterprise query editor)', () => {
  it('passes on an unreadable 2xx response when the response arrives', async () => {
    const { saveFirestorePipelineRun } = await content()

    saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: DATABASE,
        firestorePipelineStatus: 200,
        firestorePipelineText: JSON.stringify({ rowsV2: [] }),
        firestorePipelineRows: true,
      },
      {} as any,
    )

    expect(sent).toEqual([{ point: 'pipeline_rows_unparsed', shape: 'rowsV2', edition: 'enterprise', lang: 'ko' }])
  })

  it('does not pass on measured responses (including 0 rows, a failed run and MongoDB-compatible ones) or responses that are not 2xx', async () => {
    const { saveFirestorePipelineRun } = await content()
    const captures = [
      'native-fx-types',
      'native-fx-paging-out-of-order',
      'native-cells',
      'native-aggregate',
      'native-empty',
      'native-failed',
      'mongo-fx-bson',
      'mongo-insert',
    ]

    for (const capture of captures) {
      saveFirestorePipelineRun(
        {
          firestorePipelineDatabase: DATABASE,
          firestorePipelineStatus: 200,
          firestorePipelineText: readFileSync(
            resolve(process.cwd(), `test/fixtures/stream-pipeline-rows/${capture}.response.json`),
            'utf8',
          ),
          firestorePipelineRows: true,
        },
        {} as any,
      )
    }

    // The measured responses of the earlier request (ExecutePipeline) too.
    for (const capture of ['mongo-fx-bson', 'native-aggregate', 'native-fx-paging-two-chunks', 'native-fx-types']) {
      saveFirestorePipelineRun(
        {
          firestorePipelineDatabase: DATABASE,
          firestorePipelineStatus: 200,
          firestorePipelineText: readFileSync(
            resolve(process.cwd(), `test/fixtures/execute-pipeline/${capture}.response.json`),
            'utf8',
          ),
        },
        {} as any,
      )
    }

    saveFirestorePipelineRun(
      { firestorePipelineDatabase: DATABASE, firestorePipelineStatus: 400, firestorePipelineText: null },
      {} as any,
    )

    expect(sent).toEqual([])
  })
})

describe('query builder runQuery', () => {
  it('passes nothing on for measured responses', async () => {
    const { saveFirestoreRunQuery } = await content()

    saveFirestoreRunQuery({ firestoreRunQueryText: RUN_QUERY_TEXT }, null as any)
    saveFirestoreRunQuery({ firestoreRunQueryText: '[{"readTime":"2026-12-21T00:00:00Z"}]' }, null as any)

    expect(sent).toEqual([])
  })

  it('passes on something that is not an array or not JSON, only once per page', async () => {
    const { saveFirestoreRunQuery } = await content()

    saveFirestoreRunQuery({ firestoreRunQueryText: '{"documents":[]}' }, null as any)
    saveFirestoreRunQuery({ firestoreRunQueryText: 'not json' }, null as any)

    expect(sent).toEqual([{ point: 'runquery_unparsed', shape: 'documents', edition: undefined, lang: 'ko' }])
  })

  it('passes on query explain when explainMetrics came without execution stats', async () => {
    const { saveFirestoreRunQuery } = await content()
    const elements = JSON.parse(RUN_QUERY_TEXT) as { explainMetrics?: { executionStats?: unknown } }[]
    const last = elements.at(-1)

    expect(last?.explainMetrics?.executionStats).toBeDefined()

    if (last?.explainMetrics) {
      last.explainMetrics.executionStats = undefined
    }

    saveFirestoreRunQuery({ firestoreRunQueryText: JSON.stringify(elements) }, null as any)

    expect(points()).toEqual(['explain_metrics_missing'])
    expect(sent[0]?.shape).toBe('planSummary')
  })
})

describe('Panel view document list', () => {
  it('passes on an unreadable list, and nothing for 0 documents', async () => {
    const { saveFirestoreDocumentList } = await content()

    saveFirestoreDocumentList({ firestoreListCollection: 'users', firestoreListText: '{}' }, null as any)
    expect(sent).toEqual([])

    saveFirestoreDocumentList({ firestoreListCollection: 'users', firestoreListText: '[]' }, null as any)
    expect(sent).toEqual([{ point: 'doclist_unparsed', shape: '[empty]', edition: undefined, lang: 'ko' }])
  })
})

describe('Listen frames', () => {
  it('passes nothing on for six measured streams', async () => {
    const { saveFirestoreData } = await content()

    for (const name of ['bigcoll', 'idshapes', 'leave', 'single', 'sparse', 'types']) {
      const { chunks } = JSON.parse(
        readFileSync(resolve(process.cwd(), `test/fixtures/listen-channel/${name}.json`), 'utf8'),
      ) as { chunks: string[] }

      for (const chunk of chunks) {
        saveFirestoreData({ firestoreStreamId: name, firestoreChunkedText: chunk }, null as any)
      }
    }

    expect(sent).toEqual([])
  })

  it('passes on a frame whose brackets are closed but that is not JSON', async () => {
    const { saveFirestoreData } = await content()

    saveFirestoreData({ firestoreStreamId: 's1', firestoreChunkedText: '12\n[[1,[{x}]]]' }, null as any)

    expect(points()).toEqual(['listen_frame_unparsed'])
  })
})

describe('page messages sent by the interceptor', () => {
  it('accepts only the names of primary points: drops selftest and unknown names', async () => {
    const { saveConsoleMiss } = await content()

    saveConsoleMiss({ firexportConsoleMiss: { point: 'selftest' } }, null as any)
    saveConsoleMiss({ firexportConsoleMiss: { point: 'capture_stale', shape: 'x' } }, null as any)
    saveConsoleMiss({ firexportConsoleMiss: 'pipeline_rows_unparsed' }, null as any)
    saveConsoleMiss(null, null as any)
    expect(sent).toEqual([])

    saveConsoleMiss({ firexportConsoleMiss: { point: 'runquery_unparsed', shape: 42 } }, null as any)
    expect(sent).toEqual([{ point: 'runquery_unparsed', shape: undefined, edition: undefined, lang: 'ko' }])

    // The message sent by the Auth interceptor (2026-12-21, interceptor.auth.test.ts pins the sending side).
    saveConsoleMiss({ firexportConsoleMiss: { point: 'auth_users_unparsed', shape: 'recordsCount' } }, null as any)
    expect(sent.at(-1)).toEqual({ point: 'auth_users_unparsed', shape: 'recordsCount', edition: undefined, lang: 'ko' })
  })
})
