/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { MESSAGES } from '../utils/i18n/messages'
import { plainCache } from './helpers/cache'
import { resetPageTranslation, translatePage } from './helpers/pageTranslation'

// This is a characterization test. It is a mini e2e that runs the whole pipeline end to end inside the test runner:
// postMessage data in the interceptor's shape → saveFirestoreData → the store.documentById cache → a fake console DOM →
// useFirestoreApp().onExport → the intercepted file bytes. It pins that the writing side (DOCUMENT_NAME_PATTERN of
// saveData) and the reading side (useApp building scopeName + Document ID) go through the real modules and meet at the
// same key. This place, where the cache key is built separately in two spots, is the largest seam without a test. It
// records "the current behavior", not "the correct behavior".
//
// saveData.tsx holds its per-stream buffers and store holds documentById at the top level of the module. For each case,
// after vi.resetModules(), saveData, store and the helper (and useApp through the helper) are all dynamically imported
// from the same new registry. Measured: vi.resetModules() resets only the project's files, and externalized
// node_modules (react, wxt's fake-browser) stay singletons. So resetModules does not clear the fake-browser listeners,
// and running the pipeline twice inside one test makes the listener of the first stubBackground answer first. That is
// why runPipeline calls fakeBrowser.reset() every time. act is taken dynamically from the same registry so that it uses
// the same react instance as the hook (safe even if the externalize settings change).
//
// The fake console DOM is only a small-scale version of the real console. Passing this test does not mean that it works
// in the real console. See the header comment of util.csv.test.ts.

// As a literal it would be invisible in the source. Keep it as an escape, like util.ts does.
const BOM = '\ufeff'
const LICENSE = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }

const ERROR_TXT_HEAD =
  'Here is the list of document IDs that were likely exported as malformed data instead of complete data due to parsing failure.' +
  '\n' +
  'Please refresh and try again.' +
  '\n\n'

const STREAM = 'stream-1'
const OTHER_STREAM = 'stream-2'
const DOCUMENTS_ROOT = 'projects/demo/databases/(default)/documents'
/**
 * The project in which the real fixtures were captured. The project in the helper's URL must be set to this for the
 * read key to match.
 */
const FIXTURE_DOCUMENTS_ROOT = 'projects/firexport-test/databases/(default)/documents'

/** The cache key is document.name exactly as on the wire (see the header comment of store.ts). */
const key = (path: string) => `${DOCUMENTS_ROOT}/${path}`

// The shape of one Listen channel frame: a length prefix number + a line break + [[<id>,[<payload>]], ...] JSON. The
// builder is copied as is from test/saveData.chunks.test.ts (because of the rule against importing other test files).
function frame(...payloads: unknown[]): string {
  const json = JSON.stringify(payloads.map((payload, index) => [index + 1, [payload]]))

  return `${json.length}\n${json}`
}

function documentChange(path: string, fields: { [key: string]: unknown }, root: string = DOCUMENTS_ROOT) {
  return {
    documentChange: {
      document: {
        createTime: '2024-01-01T00:00:00Z',
        fields,
        name: `${root}/${path}`,
        updateTime: '2024-01-02T00:00:00Z',
      },
      targetIds: [6],
    },
  }
}

type Fixture = { chunkCount: number; totalChars: number; chunks: string[] }

function loadFixture(name: string): Fixture {
  // saveData.realCapture.test.ts reads with new URL(relative path, import.meta.url), but in the happy-dom environment
  // import.meta.url is not a file path ('/test/...') and readFileSync fails with ENOENT (measured). vitest's cwd is the
  // project root, so resolve from there.
  return JSON.parse(readFileSync(resolve(process.cwd(), `test/fixtures/listen-channel/${name}.json`), 'utf8'))
}

/**
 * Gets a new module registry for each case. saveData, store and the helper must all be loaded after the same reset for
 * useApp to read the store that saveFirestoreData wrote. fake-browser is an externalized singleton that resetModules
 * does not clear; reset() in runPipeline takes care of the listeners.
 */
async function loadIsolated() {
  vi.resetModules()

  const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')
  const store = await import('../entrypoints/app.content/firestore/store')
  const helper = await import('./helpers/firestoreApp')
  const { act } = await import('react')

  const feedChunk = (firestoreChunkedText: string, firestoreStreamId: string = STREAM) => {
    saveFirestoreData({ firestoreStreamId, firestoreChunkedText }, null as any)
  }

  return { feedChunk, store, helper, act }
}

// happy-dom (20.x) does not implement window.alert at all (undefined). spyOn is impossible, so it is planted with
// stubGlobal; without it, useApp's alert(...) call dies with a ReferenceError.
function spyAlert() {
  const spy = vi.fn()
  vi.stubGlobal('alert', spy)
  return spy
}

function downloadAt(downloads: Array<{ filename: string; blob: Blob }>, index: number) {
  const download = downloads.at(index)

  if (!download) {
    throw new Error(`no download at ${index}`)
  }

  return download
}

/**
 * One pass through the pipeline: isolated load → background stub → URL → feed the chunks → console DOM → mount the hook
 * → onExport → collect downloads, track calls and alerts. feed fills the cache and render draws the console (the
 * helper's single-page console when omitted).
 */
async function runPipeline({
  license = LICENSE,
  format = 'csv',
  scopeType = 'collection',
  scopeName = 'users',
  project,
  feed,
  render,
}: {
  license?: typeof LICENSE | null
  format?: 'csv' | 'json'
  scopeType?: string
  scopeName?: string
  project?: string
  feed?: (feedChunk: (chunkedText: string, streamId?: string) => void) => void
  render: (loaded: Awaited<ReturnType<typeof loadIsolated>>) => void
}) {
  // When a second pipeline runs inside one test, clear the listener of the earlier stubBackground. fake-browser is an
  // externalized singleton, so the resetModules in loadIsolated cannot clear it (measured: without this, the listener
  // registered first answers first and the license setting of the second run is ignored).
  fakeBrowser.reset()

  const loaded = await loadIsolated()
  const { helper, act } = loaded

  const trackCalls = helper.stubBackground({ license })
  helper.setConsoleUrl({ query: 'q1', scopeType, scopeName, project })

  feed?.(loaded.feedChunk)
  render(loaded)

  const downloads = helper.captureDownloads()
  const alerts = spyAlert()
  const hook = await helper.renderFirestoreHook()

  await act(async () => {
    await hook.current().onExport({ format })
  })
  await helper.flushAsync()
  await hook.unmount()

  return { trackCalls, downloads, alerts, store: loaded.store }
}

/**
 * A fake console with two pages. It is a shortened version of renderConsole from test/util.scrapQueryResult.test.ts:
 * only the synchronous tbody swap, without the delay and stall options. It runs on real timers, so only the 10ms wait
 * per move of scrapQueryResult really elapses (unlike the helper's renderConsolePage, which draws a single page, here
 * the page really changes).
 */
function renderPagedConsole({
  headers,
  pages,
  pageHeaders,
  pagesPerMove = 1,
}: {
  headers: string[]
  pages: string[][][]
  /**
   * A different th per page. When given, thead is swapped as well on a page change (in the console, the set of columns
   * can differ from page to page).
   */
  pageHeaders?: string[][]
  /**
   * The number of pages one Next or Previous moves (2026-10-22). When it is not 1, the console skips pages. Past the
   * end it stops at the end.
   */
  pagesPerMove?: number
}) {
  let totalRowCount = 0
  for (const rows of pages) {
    totalRowCount += rows.length
  }

  const rowsHtml = (rows: string[][]) =>
    rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')

  document.body.innerHTML = `
    <table>
      <thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead>
      <tbody></tbody>
    </table>
    <mat-paginator>
      <div class="mat-mdc-paginator-range-label"></div>
      <button aria-label="Previous page"></button>
      <button aria-label="Next page"></button>
    </mat-paginator>
  `

  const tbody = document.querySelector('table tbody') as HTMLElement
  const label = document.querySelector('.mat-mdc-paginator-range-label') as HTMLElement
  const prevButton = document.querySelector('button[aria-label="Previous page"]') as HTMLButtonElement
  const nextButton = document.querySelector('button[aria-label="Next page"]') as HTMLButtonElement

  let pageIndex = 0

  function paint() {
    let start = 1
    for (let i = 0; i < pageIndex; i += 1) {
      start += pages[i]?.length ?? 0
    }
    const end = start + (pages[pageIndex]?.length ?? 0) - 1

    label.textContent = `${start} - ${end} / ${totalRowCount}`
    prevButton.setAttribute('aria-disabled', pageIndex === 0 ? 'true' : 'false')
    nextButton.setAttribute('aria-disabled', pageIndex >= pages.length - 1 ? 'true' : 'false')
    tbody.innerHTML = rowsHtml(pages[pageIndex] ?? [])

    const theadRow = document.querySelector('table thead tr') as HTMLElement
    const pageHeader = pageHeaders?.[pageIndex]

    if (pageHeader) {
      theadRow.innerHTML = pageHeader.map((header) => `<th>${header}</th>`).join('')
    }
  }

  nextButton.addEventListener('click', () => {
    if (pageIndex < pages.length - 1) {
      pageIndex = Math.min(pages.length - 1, pageIndex + pagesPerMove)
      paint()
    }
  })
  prevButton.addEventListener('click', () => {
    if (pageIndex > 0) {
      pageIndex = Math.max(0, pageIndex - pagesPerMove)
      paint()
    }
  })

  paint()
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetPageTranslation()
})

describe('export pipeline (chunk → cache → console DOM → onExport → file)', () => {
  it('advanced round trip: two documents in one frame become the cache, and cache values override the CSV of a console that draws the same documents', async () => {
    const { downloads, alerts, trackCalls } = await runPipeline({
      feed: (feedChunk) => {
        feedChunk(
          frame(
            documentChange('users/u1', { name: { stringValue: 'kim-wire' }, age: { integerValue: '31' } }),
            documentChange('users/u2', { name: { stringValue: 'lee-wire' }, age: { integerValue: '41' } }),
          ),
        )
      },
      render: ({ helper }) => {
        helper.renderConsolePage({
          headers: ['Document ID', 'name', 'age'],
          rows: [
            ['u1', '"kim"', '30'],
            ['u2', '"lee"', '40'],
          ],
          totalLabel: '1 - 2 / 2',
        })
      },
    })

    expect(downloads).toHaveLength(1)

    const csv = downloadAt(downloads, 0)
    expect(csv.filename).toMatch(/^firexport_\d+\.csv$/)
    // The DOM drew kim/30, but the wire cache (kim-wire/31) overrides it. Only the Document ID is the DOM value.
    await expect(csv.blob.text()).resolves.toBe(
      `${BOM}"Document ID","name","age"\n"u1","kim-wire","31"\n"u2","lee-wire","41"`,
    )

    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls.at(0)?.props).toMatchObject({ count_cache: 2, count_noCache: 0, count_partial: 0 })
  })

  it('the cache overrides a field whose column name contains a space too, because the header is read from the raw text the console drew (regression)', async () => {
    // Exports of a collection with a field named `"suspended "` used to go out as cache_partial. The header was read
    // with innerText.trim(), so the column name became 'suspended'; that key is not in the cached document, so only
    // that column was not restored, and the column name in the file differed from the original too. The console draws
    // headers as ' ' + name + ' ' (measured), so we strip exactly one template space from each side.
    const { downloads, trackCalls } = await runPipeline({
      feed: (feedChunk) => {
        feedChunk(
          frame(
            documentChange('users/u1', {
              nombre: { stringValue: 'ACME-wire' },
              'suspended ': { booleanValue: true },
            }),
          ),
        )
      },
      render: ({ helper }) => {
        helper.renderConsolePage({
          headers: [' Document ID ', ' nombre ', ' suspended  '],
          rows: [['u1', '"ACME"', 'false']],
          totalLabel: '1 - 1 / 1',
        })
      },
    })

    // The column name is the wire's field name as is (including the trailing space), and the value comes from the cache
    // too.
    await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
      `${BOM}"Document ID","nombre","suspended "\n"u1","ACME-wire","true"`,
    )

    expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'ok', count_partial: 0, count_absentField: 0 })
  })

  it('basic/advanced branch: only the timestamp, the string with a line break and the nested map differ; strings, integers and booleans come out the same', async () => {
    // This reproduces, at the pipeline level, the measurement that advanced really changes only a few values. With the
    // same cache and the same console it runs twice, without and with a license, and pins the final CSVs side by side.
    //
    // The cells have the shape the console draws.
    // - timestamp: the console draws a string converted to the browser's language and time zone. detect takes it as a
    //   timestamp by text.includes('UTC'), and parse returns the raw text as is.
    // - A string with a line break: in a real browser, innerText folds line breaks into spaces in a white-space: normal
    //   cell, so the text read from the console cell is drawn as 'line1 line2'. Only advanced restores the line break.
    // - A nested map: how the real console draws a nested map exactly has not been checked in a browser. Here we
    //   exercise a real weakness of parse: the `(\w+):\s` replacement also catches the 'a: ' **inside** a string value,
    //   so JSON.parse throws and scrapTable falls back to the raw cell string. advanced restores the object, which goes
    //   out through JSON.stringify.
    const feed = (feedChunk: (chunkedText: string, streamId?: string) => void) => {
      feedChunk(
        frame(
          documentChange('users/u1', {
            name: { stringValue: 'kim' },
            age: { integerValue: '30' },
            active: { booleanValue: true },
            ts: { timestampValue: '2026-08-24T04:16:09.012207Z' },
            note: { stringValue: 'line1\nline2' },
            profile: { mapValue: { fields: { l1: { mapValue: { fields: { msg: { stringValue: 'a: b' } } } } } } },
          }),
        ),
      )
    }

    const render = ({ helper }: Awaited<ReturnType<typeof loadIsolated>>) => {
      helper.renderConsolePage({
        headers: ['Document ID', 'name', 'age', 'active', 'ts', 'note', 'profile'],
        rows: [
          [
            'u1',
            '"kim"',
            '30',
            'true',
            '2026년 8월 24일 오후 1시 16분 9초 UTC+9',
            '"line1 line2"',
            '{l1: {msg: "a: b"}}',
          ],
        ],
        totalLabel: '1 - 1 / 1',
      })
    }

    const basic = await runPipeline({ license: null, feed, render })
    const advanced = await runPipeline({ license: LICENSE, feed, render })

    expect(basic.downloads).toHaveLength(1)
    expect(advanced.downloads).toHaveLength(1)

    // basic: the console's displayed values as they are. The timestamp is the Korean string, note is the folded single
    // line, and profile is the raw cell string because parse failed and fell back (CSV escaping only doubles the
    // quotes).
    await expect(downloadAt(basic.downloads, 0).blob.text()).resolves.toBe(
      `${BOM}"Document ID","name","age","active","ts","note","profile"\n` +
        '"u1","kim","30","true","2026년 8월 24일 오후 1시 16분 9초 UTC+9","line1 line2","{l1: {msg: ""a: b""}}"',
    )

    // advanced: only three columns change to cache values: the ISO timestamp, the string with a line break (a real line
    // break inside the field), and the nested map through JSON.stringify. name/age/active (and Document ID) have the
    // same values as basic.
    await expect(downloadAt(advanced.downloads, 0).blob.text()).resolves.toBe(
      `${BOM}"Document ID","name","age","active","ts","note","profile"\n` +
        '"u1","kim","30","true","2026-08-24T04:16:09.012207Z","line1\nline2","{""l1"":{""msg"":""a: b""}}"',
    )

    expect(advanced.trackCalls.at(0)?.props).toMatchObject({ count_cache: 1, count_noCache: 0, count_partial: 0 })
  })

  it('chunk split: the cache is completed and used by the export even when one frame is split mid-JSON into two postMessages', async () => {
    const text = frame(documentChange('users/u1', { name: { stringValue: 'kim-wire' }, age: { integerValue: '31' } }))

    const { downloads, store } = await runPipeline({
      feed: (feedChunk) => {
        feedChunk(text.slice(0, 60))
        feedChunk(text.slice(60))
      },
      render: ({ helper, store }) => {
        // The two pieces have been joined, and the cache is already complete.
        expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim-wire', age: 31 } })

        helper.renderConsolePage({
          headers: ['Document ID', 'name', 'age'],
          rows: [['u1', '"kim"', '30']],
          totalLabel: '1 - 1 / 1',
        })
      },
    })

    expect(downloads).toHaveLength(1)
    await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
      `${BOM}"Document ID","name","age"\n"u1","kim-wire","31"`,
    )
    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim-wire', age: 31 } })
  })

  it('real fixture (single.json): fed the captured chunks in order, the advanced export uses the cached values', async () => {
    // A capture of the real console's backchannel from 2026-08-24. noop and targetChange are mixed in, and one chunk
    // holds several frames. The only document is /test/bz5GfWEmkOKuPoTXBkrs { a: 'aaa' }.
    const fixture = loadFixture('single')

    const { downloads, store } = await runPipeline({
      scopeName: 'test',
      project: 'firexport-test',
      feed: (feedChunk) => {
        for (const chunk of fixture.chunks) {
          feedChunk(chunk)
        }
      },
      render: ({ helper }) => {
        helper.renderConsolePage({
          headers: ['Document ID', 'a'],
          rows: [['bz5GfWEmkOKuPoTXBkrs', '"dom"']],
          totalLabel: '1 - 1 / 1',
        })
      },
    })

    expect(plainCache(store.documentById)).toEqual({
      [`${FIXTURE_DOCUMENTS_ROOT}/test/bz5GfWEmkOKuPoTXBkrs`]: { a: 'aaa' },
    })

    // The cache matched, so only one CSV goes out without an error txt, and the DOM's "dom" is overridden by aaa.
    expect(downloads).toHaveLength(1)
    await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
      `${BOM}"Document ID","a"\n"bz5GfWEmkOKuPoTXBkrs","aaa"`,
    )
  })

  it('multi-page basic: the rows scraped across two pages are all merged into one CSV', async () => {
    const { downloads, alerts, trackCalls } = await runPipeline({
      license: null,
      render: () => {
        renderPagedConsole({
          headers: ['Document ID', 'name'],
          pages: [
            [
              ['d1', '"kim"'],
              ['d2', '"lee"'],
            ],
            [['d3', '"park"']],
          ],
        })
      },
    })

    expect(downloads).toHaveLength(1)

    const csv = downloadAt(downloads, 0)
    expect(csv.filename).toMatch(/^firexport_\d+\.csv$/)
    await expect(csv.blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"d1","kim"\n"d2","lee"\n"d3","park"`)

    // The total row count in the label (1 - 2 / 3) matches the number of scraped rows, so there is no row count
    // warning.
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls.at(0)?.props).toMatchObject({ count_table: 3, count_expected: 3, count_missing: 0 })
  })

  // This is a regression test (2026-10-22). The console moved three pages per step, and a CSV with only some of the
  // rows went out as a success. Before the fix, this console downloaded a file with the five rows d1, d2, d5, d6 and d7
  // and showed rowWarning(5, 7). Now there is no file; the message says where it happened, and the event's reason is
  // the closed value `page_jumped`.
  it('multi-page basic: when the console skips pages, writes no file and reports from where to where it jumped', async () => {
    const { downloads, alerts, trackCalls } = await runPipeline({
      license: null,
      render: () => {
        renderPagedConsole({
          headers: ['Document ID', 'name'],
          pages: [
            [
              ['d1', '"kim"'],
              ['d2', '"lee"'],
            ],
            [
              ['d3', '"park"'],
              ['d4', '"choi"'],
            ],
            [
              ['d5', '"jung"'],
              ['d6', '"kang"'],
            ],
            [['d7', '"yoon"']],
          ],
          pagesPerMove: 2,
        })
      },
    })

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledTimes(1)
    expect(alerts).toHaveBeenCalledWith(MESSAGES.en.alert.pageJumped(2, 5))
    expect(trackCalls).toHaveLength(1)
    expect(trackCalls.at(0)?.props).toMatchObject({ success: false, failure_reason: 'page_jumped' })
  })

  // This is a regression test (2026-11-02). In a translated query builder even the column names are translated
  // (measured: `label` → `nhãn`, `Document ID` → `Mã số tài liệu`, the value `"row 11"` → `"hàng 11"`). Before the fix,
  // aria-label changed as well, so it died with `no prev button`, which is what kept a wrong file from going out.
  it.each([
    { name: 'basic', license: null },
    { name: 'advanced', license: LICENSE },
  ])(
    'on a translated page, writes no file, asks to turn the translation off, and reports page_translated ($name)',
    async ({ license }) => {
      const { downloads, alerts, trackCalls } = await runPipeline({
        license,
        render: () => {
          renderPagedConsole({
            headers: ['Document ID', 'name'],
            pages: [[['d1', '"kim"']], [['d2', '"lee"']]],
          })
          translatePage({ language: 'ru' })
        },
      })

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledTimes(1)
      expect(alerts).toHaveBeenCalledWith(MESSAGES.en.alert.pageTranslated)
      expect(trackCalls).toHaveLength(1)
      expect(trackCalls.at(0)?.props).toMatchObject({
        success: false,
        failure_reason: 'page_translated',
        stream: false,
      })
    },
  )

  // This is a regression test (2026-09-23). The first row of the first page used to define the header, and rows were
  // written by position. A column found only on the second page (`age`) was not in the header, and d3's `"park","40"`
  // went out as three cells under a two-column header, so whoever opened the file could not tell which column was age.
  it('multi-page basic: a column found only on the second page is in the header too, and that cell is blank in the rows of the first page', async () => {
    const { downloads, alerts } = await runPipeline({
      license: null,
      render: () => {
        renderPagedConsole({
          headers: ['Document ID', 'name'],
          pageHeaders: [
            ['Document ID', 'name'],
            ['Document ID', 'name', 'age'],
          ],
          pages: [
            [
              ['d1', '"kim"'],
              ['d2', '"lee"'],
            ],
            [['d3', '"park"', '40']],
          ],
        })
      },
    })

    await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
      `${BOM}"Document ID","name","age"\n"d1","kim",""\n"d2","lee",""\n"d3","park","40"`,
    )
    expect(alerts).not.toHaveBeenCalled()
  })

  // This is a regression test. Before 2026-09-08, the whole cache was cleared whenever a chunk's firestoreContext (the
  // page URL) differed from the previous one, and that was the main cause of cache_miss: the console does not send a
  // document again once it has been received, so the cleared documents never came back.
  it('stream switch: the earlier cache survives after a chunk of another stream arrives, and advanced uses its values', async () => {
    const { downloads, store, trackCalls } = await runPipeline({
      feed: (feedChunk) => {
        feedChunk(frame(documentChange('users/u1', { name: { stringValue: 'kim-wire' } })))

        // When a chunk of another stream (formerly, another page URL) arrives, documentById stays as it is.
        feedChunk(frame('noop'), OTHER_STREAM)
      },
      render: ({ helper, store }) => {
        expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim-wire' } })

        helper.renderConsolePage({
          headers: ['Document ID', 'name'],
          rows: [['u1', '"kim"']],
          totalLabel: '1 - 1 / 1',
        })
      },
    })

    // The cache is alive, so the CSV goes out with the wire values and there is no error txt.
    expect(downloads).toHaveLength(1)
    await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","kim-wire"`)
    expect(trackCalls.at(0)?.props).toMatchObject({ count_cache: 1, count_noCache: 0, integrity: 'ok' })
    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim-wire' } })
  })

  it('advanced cache miss: a document not in the cache goes out with DOM values, and its path is recorded in the error txt', async () => {
    const { downloads, trackCalls } = await runPipeline({
      feed: (feedChunk) => {
        feedChunk(frame(documentChange('users/u1', { name: { stringValue: 'kim-wire' } })))
      },
      render: ({ helper }) => {
        helper.renderConsolePage({
          headers: ['Document ID', 'name'],
          rows: [
            ['u1', '"kim"'],
            ['u2', '"lee"'],
          ],
          totalLabel: '1 - 2 / 2',
        })
      },
    })

    // u1 has cache values, u2 has DOM values. On a paid plan an error txt follows, and it holds the paths without the
    // prefix.
    expect(downloads).toHaveLength(2)
    await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
      `${BOM}"Document ID","name"\n"u1","kim-wire"\n"u2","lee"`,
    )
    expect(downloadAt(downloads, 1).filename).toMatch(/^firexport_error_\d+\.txt$/)
    await expect(downloadAt(downloads, 1).blob.text()).resolves.toBe(`${ERROR_TXT_HEAD}/users/u2`)
    expect(trackCalls.at(0)?.props).toMatchObject({ count_cache: 1, count_noCache: 1, integrity: 'cache_miss' })
  })

  it('drops the entries of other databases at export time and does not count them in count_cache', async () => {
    const OTHER_DATABASE_ROOT = 'projects/other/databases/(default)/documents'

    const { downloads, store, trackCalls } = await runPipeline({
      feed: (feedChunk) => {
        // Even when the same path of two projects arrives mixed in one stream, the keys differ, so they do not collide.
        feedChunk(
          frame(
            documentChange('users/u1', { name: { stringValue: 'kim-wire' } }),
            documentChange('users/u1', { name: { stringValue: 'other-wire' } }, OTHER_DATABASE_ROOT),
          ),
        )
      },
      render: ({ helper, store }) => {
        expect(Object.keys(store.documentById).sort()).toEqual([key('users/u1'), `${OTHER_DATABASE_ROOT}/users/u1`])

        helper.renderConsolePage({
          headers: ['Document ID', 'name'],
          rows: [['u1', '"kim"']],
          totalLabel: '1 - 1 / 1',
        })
      },
    })

    // Only documents of the same database as the URL's project (demo) are used.
    expect(downloads).toHaveLength(1)
    await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","kim-wire"`)
    expect(trackCalls.at(0)?.props).toMatchObject({ count_cache: 1, count_noCache: 0 })
    // The export dropped the entries of the other database along the way.
    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim-wire' } })
  })

  it('CSV values go into their own columns even when the keys differ per row (subcollection cell) (regression, fixed 2026-09-23)', async () => {
    // scrapTable skips a cell with a button (a subcollection), so the second row has no name key. entitiesToCsv used to
    // build the header from the first row's keys and write each row by position with Object.values(), so a file in
    // which the second row's age (40) sat under the header "name" (`"u2","40"`) was saved without a warning (known
    // bug). Now the columns are the union over all rows, and each cell finds its column by name (csv.ts); a missing
    // cell is blank.
    const { downloads, alerts } = await runPipeline({
      license: null,
      render: ({ helper }) => {
        helper.renderConsolePage({
          headers: ['Document ID', 'name', 'age'],
          rows: [
            ['u1', '"kim"', '30'],
            ['u2', '<button>subcollection</button>', '40'],
          ],
          totalLabel: '1 - 2 / 2',
        })
      },
    })

    expect(downloads).toHaveLength(1)
    await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
      `${BOM}"Document ID","name","age"\n"u1","kim","30"\n"u2","","40"`,
    )
    // The row count is still 2 rows = 2 in the label, so there is no warning.
    expect(alerts).not.toHaveBeenCalled()
  })

  it('JSON pipeline: exporting the advanced round trip as JSON gives the cache values from JSON.parse', async () => {
    const { downloads } = await runPipeline({
      format: 'json',
      feed: (feedChunk) => {
        feedChunk(
          frame(
            documentChange('users/u1', { name: { stringValue: 'kim-wire' }, age: { integerValue: '31' } }),
            documentChange('users/u2', { name: { stringValue: 'lee-wire' }, age: { integerValue: '41' } }),
          ),
        )
      },
      render: ({ helper }) => {
        helper.renderConsolePage({
          headers: ['Document ID', 'name', 'age'],
          rows: [
            ['u1', '"kim"', '30'],
            ['u2', '"lee"', '40'],
          ],
          totalLabel: '1 - 2 / 2',
        })
      },
    })

    expect(downloads).toHaveLength(1)

    const json = downloadAt(downloads, 0)
    expect(json.filename).toMatch(/^firexport_\d+\.json$/)

    // JSON goes out without a BOM (a deliberate asymmetry in util.ts). The values are the same merged result as in the
    // CSV.
    const text = await json.blob.text()
    expect(text.startsWith(BOM)).toBe(false)
    expect(JSON.parse(text)).toEqual([
      { 'Document ID': 'u1', name: 'kim-wire', age: 31 },
      { 'Document ID': 'u2', name: 'lee-wire', age: 41 },
    ])
  })
})
