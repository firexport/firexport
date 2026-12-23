/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import { cachedDocuments } from './helpers/cache'
import {
  captureDownloads,
  flushAsync,
  renderConsolePage,
  renderFirestoreHook,
  setConsoleUrl,
  stubBackground,
} from './helpers/firestoreApp'
import type { StubLicense } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// A characterization test. Pins onExport of useFirestoreApp, the whole export orchestration, at the hook level: scrape
// → cache merge (advanced) → save the file → error txt → track → row count check alert.
// It records "what it does now", not "the correct behavior". See the header comment of util.csv.test.ts.
//
// The fake console DOM is a single page, so scrapQueryResult finishes without timers, and fake timers are not used. The
// advanced cache is seeded with extendDocumentById, using exactly the key shape that saveData writes (the wire
// document.name as is: 'projects/{p}/databases/{db}/documents/collection/document'). The helper URL has project demo
// and database -default-, so the prefix on the read side is DOCUMENTS_ROOT below.
//
// The trial branch is not tested: the place that passes isTrial: true is commented out, so it is unreachable and
// isTrial is always false.

// Written as a literal, it would be invisible in the source. It is kept as an escape, as in util.ts.
const BOM = '\ufeff'
const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }

const ERROR_TXT_HEAD =
  'Here is the list of document IDs that were likely exported as malformed data instead of complete data due to parsing failure.' +
  '\n' +
  'Please refresh and try again.' +
  '\n\n'

const DOCUMENTS_ROOT = 'projects/demo/databases/(default)/documents'

/**
 * The cache key. It only matches if it equals the prefix the read side builds from the URL (readDatabasePrefix in
 * util.ts).
 */
const key = (path: string) => `${DOCUMENTS_ROOT}/${path}`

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

/** The unix timestamp part of a file name, for checking that 'firexport_error_<unix>.txt uses the same unix'. */
function unixOf(filename: string) {
  const matched = /_(\d+)\.\w+$/.exec(filename)

  if (!matched) {
    throw new Error(`no unix in filename: ${filename}`)
  }

  return matched[1]
}

/** The common path: stub → URL → console DOM → mount the hook → one onExport → flush track. */
async function runExport({
  license = null,
  format = 'csv',
  scopeType = 'collection',
  scopeName = 'users',
  query = 'q1',
  headers,
  rows,
  totalLabel,
}: {
  license?: StubLicense | null
  format?: 'csv' | 'json'
  scopeType?: string
  scopeName?: string
  query?: string
  headers: string[]
  rows: string[][]
  totalLabel?: string
}) {
  const trackCalls = stubBackground({ license })
  setConsoleUrl({ query, scopeType, scopeName })
  renderConsolePage({ headers, rows, totalLabel })

  const downloads = captureDownloads()
  const alerts = spyAlert()
  const hook = await renderFirestoreHook()

  await act(async () => {
    await hook.current().onExport({ format })
  })
  await flushAsync()

  // The summary passed to the card (ExportNotice). Read before unmounting.
  const exportDiff = hook.current().exportDiff

  await hook.unmount()

  return { trackCalls, downloads, alerts, exportDiff }
}

beforeEach(() => {
  resetDocumentById()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useFirestoreApp.onExport', () => {
  describe('basic (license null)', () => {
    it('exports the DOM rows as they are to CSV, with the file name firexport_<unix>.csv', async () => {
      const { downloads, alerts } = await runExport({
        headers: ['Document ID', 'name', 'age'],
        rows: [
          ['u1', '"kim"', '30'],
          ['u2', '"lee"', '40'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      expect(downloads).toHaveLength(1)

      const csv = downloadAt(downloads, 0)
      expect(csv.filename).toMatch(/^firexport_\d+\.csv$/)
      await expect(csv.blob.text()).resolves.toBe(`${BOM}"Document ID","name","age"\n"u1","kim","30"\n"u2","lee","40"`)

      expect(alerts).not.toHaveBeenCalled()
    })

    it('basic exports the DOM values as they are even when the cache has values, and makes no error txt', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-cached' } }))

      const { downloads } = await runExport({
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
        totalLabel: '1 - 1 / 1',
      })

      // The cache lookup (the noCacheIds count) runs for basic too, but the exported rows are the original rows.
      expect(downloads).toHaveLength(1)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","kim"`)
    })
  })

  describe('advanced (with a license)', () => {
    it('when everything is cached, cache values overwrite DOM values, with the file name firexport_<unix>.csv', async () => {
      extendDocumentById(
        cachedDocuments({
          [key('users/u1')]: { name: 'kim-cached', age: 31 },
          [key('users/u2')]: { name: 'lee-cached', age: 41 },
        }),
      )

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name', 'age'],
        rows: [
          ['u1', '"kim"', '30'],
          ['u2', '"lee"', '40'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      expect(downloads).toHaveLength(1)

      const csv = downloadAt(downloads, 0)
      expect(csv.filename).toMatch(/^firexport_\d+\.csv$/)
      // The Document ID column always keeps the DOM value, because the cached document has no such key (it does not
      // count as partial either).
      await expect(csv.blob.text()).resolves.toBe(
        `${BOM}"Document ID","name","age"\n"u1","kim-cached","31"\n"u2","lee-cached","41"`,
      )

      expect(trackCalls.at(0)?.props).toMatchObject({
        count_cache: 2,
        count_noCache: 0,
        count_partial: 0,
        licensed: true,
        license_id: 4242,
      })
    })

    it('on a cache miss, saves the CSV first and then lists the missing ids in firexport_error_<unix>.txt with the same unix', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-cached', age: 31 } }))

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name', 'age'],
        rows: [
          ['u1', '"kim"', '30'],
          ['u2', '"lee"', '40'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      // Pins the order too: the CSV always comes first. Even when there is an error txt, the data file has already gone
      // out.
      expect(downloads).toHaveLength(2)

      const csv = downloadAt(downloads, 0)
      const errorTxt = downloadAt(downloads, 1)

      expect(csv.filename).toMatch(/^firexport_\d+\.csv$/)
      // The row that missed goes out with its DOM values.
      await expect(csv.blob.text()).resolves.toBe(
        `${BOM}"Document ID","name","age"\n"u1","kim-cached","31"\n"u2","lee","40"`,
      )

      expect(errorTxt.filename).toMatch(/^firexport_error_\d+\.txt$/)
      expect(unixOf(errorTxt.filename)).toBe(unixOf(csv.filename))
      await expect(errorTxt.blob.text()).resolves.toBe(`${ERROR_TXT_HEAD}/users/u2`)

      expect(trackCalls.at(0)?.props).toMatchObject({ count_noCache: 1, count_partial: 0 })
    })

    it('with a partial cache (one column missing), only that column keeps the DOM value, and only count_partial is counted, without an error txt', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-cached' } }))

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name', 'age'],
        rows: [['u1', '"kim"', '30']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(1)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
        `${BOM}"Document ID","name","age"\n"u1","kim-cached","30"`,
      )

      expect(trackCalls.at(0)?.props).toMatchObject({ count_noCache: 0, count_partial: 1 })
    })

    // regression (2026-10-10; before that it was a characterization test that recorded 'the cache cannot add columns').
    // By default the console's result table renders only the first 49 of the page's fields (console bundle, measured on
    // `fx_wide`), and it also leaves fields turned off in the column picker out of the DOM. The two are told apart:
    // when there are 49 fields or fewer, a field that is not rendered was **turned off by the user** and is left out of
    // the whole file (columnSelection.ts). Beyond the 49th, advanced fills the fields in from the cache, and for basic
    // the card says they are missing.
    describe('fields the console did not draw', () => {
      const field = (k: number) => `f${String(k).padStart(2, '0')}`
      const WIDE = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [field(i + 1), i + 1]))
      /** The console's default: `Document ID` and the first 49. `without` is what the user turned off. */
      const shown = (without: string[] = []) =>
        Array.from({ length: 49 }, (_, i) => field(i + 1)).filter((name) => !without.includes(name))

      it('with 49 fields or fewer, a field that is not rendered was turned off by the user, so advanced does not fill it in either and leaves it out of the file', async () => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: { age: 30, name: 'kim-cached', wireOnly: 'hidden' } }))

        const { downloads, trackCalls } = await runExport({
          license: LICENSE,
          headers: ['Document ID', 'name'],
          rows: [['u1', '"kim"']],
          totalLabel: '1 - 1 / 1',
        })

        await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
          `${BOM}"Document ID","name"\n"u1","kim-cached"`,
        )
        // A field turned off does not count as 'a field the console did not draw'. `columns_hidden` is the number of
        // fields turned off (the names are not sent).
        expect(trackCalls.at(0)?.props).toMatchObject({ count_partial: 0, hidden_fields: 0, columns_hidden: 2 })
      })

      it('the same for basic: fields turned off are not reported as missing, so there is no card', async () => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: { age: 30, name: 'kim', wireOnly: 'hidden' } }))

        const { downloads, trackCalls, exportDiff } = await runExport({
          headers: ['Document ID', 'name'],
          rows: [['u1', '"kim"']],
          totalLabel: '1 - 1 / 1',
        })

        await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","kim"`)
        expect(exportDiff).toBeNull()
        expect(trackCalls.at(0)?.props).toMatchObject({ hidden_fields: 0, columns_hidden: 2 })
      })

      it('advanced fills in fields beyond the 49th in alphabetical order, and the counts stay as before', async () => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: WIDE }))

        const headers = ['Document ID', ...shown()]
        const { downloads, trackCalls } = await runExport({
          license: LICENSE,
          headers,
          rows: [['u1', ...shown().map((name) => String(WIDE[name]))]],
          totalLabel: '1 - 1 / 1',
        })

        const [header, row] = (await downloadAt(downloads, 0).blob.text()).replace(BOM, '').split('\n')

        expect(header).toBe(['Document ID', ...Object.keys(WIDE)].map((name) => `"${name}"`).join(','))
        expect(row).toBe(['u1', ...Object.values(WIDE)].map((value) => `"${value}"`).join(','))
        // Filled-in fields have no console text, so neither the counters nor advanced_diff look at them.
        // `hidden_fields` is the number of fields filled in.
        expect(trackCalls.at(0)?.props).toMatchObject({
          count_partial: 0,
          count_absentField: 0,
          advanced_diff_cells: 0,
          hidden_fields: 11,
          columns_hidden: 0,
        })
      })

      it('basic does not fill in fields beyond the 49th, and the card reports the missing fields', async () => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: WIDE }))

        const { downloads, trackCalls, exportDiff } = await runExport({
          headers: ['Document ID', ...shown()],
          rows: [['u1', ...shown().map((name) => String(WIDE[name]))]],
          totalLabel: '1 - 1 / 1',
        })

        const [header] = (await downloadAt(downloads, 0).blob.text()).replace(BOM, '').split('\n')

        expect(header?.split(',')).toHaveLength(50)
        expect(exportDiff).toEqual({
          cells: 0,
          groups: [],
          hiddenFields: Array.from({ length: 11 }, (_, i) => field(50 + i)),
        })
        expect(trackCalls.at(0)?.props).toMatchObject({ hidden_fields: 11, columns_hidden: 0 })
      })

      it('when the user turns off one field in a wide result, only that one is left out and fields beyond the 49th are still filled in', async () => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: WIDE }))

        const visible = shown(['f02'])
        const { downloads, trackCalls } = await runExport({
          license: LICENSE,
          headers: ['Document ID', ...visible],
          rows: [['u1', ...visible.map((name) => String(WIDE[name]))]],
          totalLabel: '1 - 1 / 1',
        })

        const [header] = (await downloadAt(downloads, 0).blob.text()).replace(BOM, '').split('\n')

        expect(header).toBe(
          ['Document ID', ...Object.keys(WIDE).filter((name) => name !== 'f02')].map((name) => `"${name}"`).join(','),
        )
        expect(trackCalls.at(0)?.props).toMatchObject({ hidden_fields: 11, columns_hidden: 1 })
      })
    })

    // regression: an empty cell rendered by the console does not mean 'missing from the cache' but 'that document does
    // not have that field'. The column used to be parsed as 0, which became a key the cached document did not have, and
    // that alone made the row count as partial. Most partial rows were of this kind.
    it('counts an empty column for a field the document does not have as count_absentField, not partial', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-cached' } }))

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name', 'age'],
        rows: [['u1', '"kim"', '']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(1)
      // age goes out as an empty cell, not 0. A missing field does not look like a field with the value 0.
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
        `${BOM}"Document ID","name","age"\n"u1","kim-cached",""`,
      )

      expect(trackCalls.at(0)?.props).toMatchObject({
        count_noCache: 0,
        count_partial: 0,
        count_absentField: 1,
      })
    })

    // regression: a phantom document without any fields is in the cache as {}. Its row is all empty cells except
    // Document ID, so it is absentField, not partial. No error txt goes out either (as before).
    it('does not count the row of a phantom document ({}) as partial', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: {} }))

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name', 'age'],
        rows: [['u1', '', '']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(1)
      expect(trackCalls.at(0)?.props).toMatchObject({
        count_noCache: 0,
        count_partial: 0,
        count_absentField: 1,
      })
    })

    // regression: a real partial stays partial, when a value is rendered on the screen but the cached document does not
    // have that key.
    // This is 'correct behavior' newly defined by this commit, so it is not a characterization test.
    it('a column that is not empty and is not in the cached document is still partial (regression)', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-cached' } }))

      const { trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name', 'age', 'nick'],
        rows: [['u1', '"kim"', '30', '']],
        totalLabel: '1 - 1 / 1',
      })

      // age has a value but is not in the cache → partial. nick is an empty cell → absentField.
      expect(trackCalls.at(0)?.props).toMatchObject({
        count_noCache: 0,
        count_partial: 1,
        count_absentField: 1,
      })
    })

    // regression: a cached document is a plain object, so `document[key]` followed the prototype chain. A Firestore
    // field named 'toString' was judged 'in the cache', and the function of Object.prototype overwrote it and went out
    // to the file.
    it("does not overwrite a column with a name like 'toString' with the function of Object.prototype", async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-cached' } }))

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name', 'toString'],
        rows: [['u1', '"kim"', '"dom-value"']],
        totalLabel: '1 - 1 / 1',
      })

      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
        `${BOM}"Document ID","name","toString"\n"u1","kim-cached","dom-value"`,
      )

      // It is a real value that is not in the cache, so it is honestly counted as partial too.
      expect(trackCalls.at(0)?.props).toMatchObject({ count_partial: 1, count_absentField: 0 })
    })
  })

  describe('building the cache key on the read side (scopeType=collection)', () => {
    // The key on the write side of saveData is the wire document.name as is. For the cache to match, the read side has
    // to build the prefix from the project/database of the URL and normalize scopeName to the form '/collection' with
    // or without slashes.
    it.each(['users', '/users', 'users/', '/users/'])(
      "scopeName '%s' is normalized to the key '.../documents/users/u1' and matches the cache",
      async (scopeName) => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'cached' } }))

        const { downloads } = await runExport({
          license: LICENSE,
          scopeName,
          headers: ['Document ID', 'name'],
          rows: [['u1', '"dom"']],
          totalLabel: '1 - 1 / 1',
        })

        // The value was overwritten and there is no error txt = the key matched.
        expect(downloads).toHaveLength(1)
        await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","cached"`)
      },
    )

    it("a nested collection 'users/u1/posts' also builds the key '.../documents/users/u1/posts/p1'", async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1/posts/p1')]: { title: 'cached' } }))

      const { downloads } = await runExport({
        license: LICENSE,
        scopeName: 'users/u1/posts',
        headers: ['Document ID', 'title'],
        rows: [['p1', '"dom"']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(1)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","title"\n"p1","cached"`)
    })

    it("a Document ID that looks like a number ('007') stays a string and finds the cache (regression)", async () => {
      // Before 2026-09-10, scrapTable also put Document ID through detect/parse, so '007' became 7. The read key was
      // '.../users/7', out of step with '.../users/007' on the write side, and paying users got an error txt with
      // '/users/7' in it. The ID is now the original text.
      extendDocumentById(cachedDocuments({ [key('users/007')]: { name: 'cached' } }))

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        format: 'json',
        headers: ['Document ID', 'name'],
        rows: [['007', '"dom"']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(1)
      await expect(downloadAt(downloads, 0).blob.text().then(JSON.parse)).resolves.toEqual([
        { 'Document ID': '007', name: 'cached' },
      ])
      expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'ok', count_noCache: 0 })
    })

    it("known bug: without a 'Document ID' column the read path is built as '/users/undefined' and goes into the error txt as is", async () => {
      // row['Document ID'] is undefined, but the template literal turns it into the string 'undefined'. Even with a
      // cache, that key ('.../documents/users/undefined') can never be found, so every row is a miss, and paying users
      // get an error txt with '/users/undefined' in it.
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'cached' } }))

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        headers: ['name', 'age'],
        rows: [['"kim"', '30']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(2)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"name","age"\n"kim","30"`)
      await expect(downloadAt(downloads, 1).blob.text()).resolves.toBe(`${ERROR_TXT_HEAD}/users/undefined`)

      // The integrity sample classifies this miss as 'no column'. A COUNT aggregation result has this shape too, but
      // since 2026-10-22 it is not a miss when the query is a COUNT (describe below).
      // The query of this case ('q1') is not an aggregation. It is kept as the signal for a column that disappeared
      // from a table that is not an aggregation (a change of the console template).
      expect(trackCalls.at(0)?.props).toMatchObject({
        count_noCache: 1,
        integrity: 'cache_miss',
        integrity_causes: { no_id: 1 },
        integrity_samples: [{ index: 0, cause: 'no_id', id_dom: null, id_read: null, id_cached: null }],
      })
    })

    // regression (2026-10-22). The console renders a COUNT result as a one-row table without a `Document ID` column.
    // It used to take the same path as the known bug above: it was judged cache_miss, and advanced got an error txt
    // with '/users/undefined'.
    // The header name is a stand-in: the name of the COUNT column in the real console was not measured, and the merge
    // does not look at column names.
    describe('COUNT aggregation result: there is no document to compare with the cache', () => {
      const COUNT_ONLY = '1|COU'
      const COUNT_WITH_WHERE = '3|WH|1|6/status|EQ|STR|7/pending|COU|LIM|2/10'

      it.each([
        ['basic', null],
        ['advanced', LICENSE],
      ])(
        '%s: the file is the row the console rendered, and integrity is aggregate without an error txt',
        async (_plan, license) => {
          extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'cached' } }))

          const { downloads, trackCalls, alerts } = await runExport({
            license,
            query: COUNT_ONLY,
            headers: ['Count'],
            rows: [['5']],
            totalLabel: '1 - 1 / 1',
          })

          expect(downloads).toHaveLength(1)
          await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Count"\n"5"`)
          expect(alerts).not.toHaveBeenCalled()

          const props = trackCalls.at(0)?.props
          expect(props).toMatchObject({
            success: true,
            count_table: 1,
            count_expected: 1,
            count_missing: 0,
            count_noCache: 0,
            count_partial: 0,
            integrity: 'aggregate',
          })
          // The integrity sample carries the rows of a bad verdict, one that is not ok. An aggregation result has nothing
          // to carry.
          expect(props).not.toHaveProperty('integrity_samples')
          expect(props).not.toHaveProperty('integrity_causes')
          expect(props).not.toHaveProperty('integrity_row')
        },
      )

      it('the same for a COUNT with WHERE', async () => {
        const { downloads, trackCalls } = await runExport({
          license: LICENSE,
          query: COUNT_WITH_WHERE,
          headers: ['Count'],
          rows: [['2']],
          totalLabel: '1 - 1 / 1',
        })

        expect(downloads).toHaveLength(1)
        expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'aggregate', count_noCache: 0 })
      })

      it('even for a COUNT query, a row with a Document ID column is paired with the cache as before', async () => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'cached' } }))

        const { downloads, trackCalls } = await runExport({
          license: LICENSE,
          format: 'json',
          query: COUNT_ONLY,
          headers: ['Document ID', 'name'],
          rows: [['u1', '"dom"']],
          totalLabel: '1 - 1 / 1',
        })

        await expect(downloadAt(downloads, 0).blob.text().then(JSON.parse)).resolves.toEqual([
          { 'Document ID': 'u1', name: 'cached' },
        ])
        expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'ok', count_noCache: 0 })
      })

      it('rows_missing wins when the row count differs from the label, since the row count check still runs', async () => {
        const { trackCalls } = await runExport({
          query: COUNT_ONLY,
          headers: ['Count'],
          rows: [['5']],
          totalLabel: '1 - 2 / 2',
        })

        expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'rows_missing', count_missing: 1 })
      })

      it('does not guess an aggregation from unknown syntax: it is cache_miss (no_id) as before', async () => {
        // parseQuery is null (`FOO` is an unknown clause). Guessing that an unknown shape is an aggregation would also
        // cover up a real failure where the column disappeared.
        const { downloads, trackCalls } = await runExport({
          license: LICENSE,
          query: '2|COU|FOO',
          headers: ['Count'],
          rows: [['5']],
          totalLabel: '1 - 1 / 1',
        })

        expect(downloads).toHaveLength(2)
        expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'cache_miss', integrity_causes: { no_id: 1 } })
      })
    })

    it("without any scopeType/scopeName in the URL, the defaults 'collection'/'/' apply and the path becomes '/<documentId>'", async () => {
      // For the default scopeName '/', the collectionPath normalization keeps the leading slash and cuts the trailing
      // one, giving ''. The path is then '/d1' and the key '.../documents/d1'. A cache seeded in that shape matches.
      extendDocumentById(cachedDocuments({ [key('d1')]: { name: 'cached' } }))

      const trackCalls = stubBackground({ license: LICENSE })
      setConsoleUrl({ query: 'q1' })
      renderConsolePage({ headers: ['Document ID', 'name'], rows: [['d1', '"dom"']], totalLabel: '1 - 1 / 1' })

      const downloads = captureDownloads()
      spyAlert()
      const hook = await renderFirestoreHook()

      await act(async () => {
        await hook.current().onExport({ format: 'csv' })
      })
      await flushAsync()
      await hook.unmount()

      // The cache matches, so the value is overwritten and there is no error txt. track carries the defaults as they
      // are.
      expect(downloads).toHaveLength(1)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"d1","cached"`)
      expect(trackCalls.at(0)?.props).toMatchObject({ scopeType: 'collection', scopeName: '/', count_noCache: 0 })
    })
  })

  describe('scopeType=collection_group', () => {
    // The contract on the read side: for collection_group, the scraped Document ID cell is the path **as is** (the key
    // has the database prefix in front of it). It only matches the key on the write side if the console renders a full
    // path with a leading slash in that column. This premise has not been confirmed in a real browser yet. The two
    // cases below only pin both sides of that contract (when it matches / when it does not) as they behave now.
    it('when the cell is a full path, that string is the cache key as is and matches', async () => {
      extendDocumentById(cachedDocuments({ [key('coll/d1')]: { name: 'cached' } }))

      const { downloads } = await runExport({
        license: LICENSE,
        scopeType: 'collection_group',
        scopeName: 'coll',
        headers: ['Document ID', 'name'],
        rows: [['/coll/d1', '"dom"']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(1)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(
        `${BOM}"Document ID","name"\n"/coll/d1","cached"`,
      )
    })

    it("when the cell is a bare id, it misses the cache seeded as '.../documents/coll/d1', and the bare id is left in the error txt", async () => {
      extendDocumentById(cachedDocuments({ [key('coll/d1')]: { name: 'cached' } }))

      const { downloads } = await runExport({
        license: LICENSE,
        scopeType: 'collection_group',
        scopeName: 'coll',
        headers: ['Document ID', 'name'],
        rows: [['d1', '"dom"']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(2)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"d1","dom"`)
      // It is not corrected by adding scopeName. A path that was not in the cell is not in the error txt either.
      await expect(downloadAt(downloads, 1).blob.text()).resolves.toBe(`${ERROR_TXT_HEAD}d1`)
    })
  })

  describe('empty result', () => {
    it("for a single row with only a Document ID column, shows alert('No data to export') and sends one export event with no_rows, without a download", async () => {
      const { downloads, alerts, trackCalls } = await runExport({
        headers: ['Document ID'],
        rows: [['u1']],
        totalLabel: '1 - 1 / 1',
      })

      expect(alerts).toHaveBeenCalledExactlyOnceWith('No data to export')
      expect(downloads).toHaveLength(0)
      // Before 2026-09-13 the early return came before requestTrack, so there was no event at all. Now all three paths
      // send one export: an attempt without rows is still an activation attempt. There are no counters yet, so they are
      // not sent.
      expect(trackCalls).toEqual([
        {
          event: 'export',
          props: {
            ...LANG,
            success: false,
            failure_reason: 'no_rows',
            plan: 'basic',
            screen: 'firestore',
            format: 'csv',
            // 'q1' is not the grammar of the console, so the query is not sent, only that it could not be read.
            query: '',
            query_unread: true,
            scopeType: 'collection',
            scopeName: 'users',
            licensed: false,
            license_id: null,
            isTrial: false,
            // INFO: Added 2026-09-23. true only for an export streamed to a file: it separates, in the event, the path
            // that opened the save dialog from the path that makes a Blob all at once as before.
            stream: false,
            csv_flatten: false,
            json_layout: null,
            csv_delimiter: 'comma',
            document_path: false,
            document_times: false,
            timestamp_format: null,
            reference_format: null,
            json_types: false,
            duration: expect.any(Number),
          },
          accountEmail: null,
        },
      ])
    })

    it('the same when the whole tbody is empty', async () => {
      const { downloads, alerts, trackCalls } = await runExport({
        headers: ['Document ID', 'name'],
        rows: [],
        totalLabel: '0 - 0 / 0',
      })

      expect(alerts).toHaveBeenCalledExactlyOnceWith('No data to export')
      expect(downloads).toHaveLength(0)
      expect(trackCalls).toHaveLength(1)
      expect(trackCalls.at(0)?.props).toMatchObject({ success: false, failure_reason: 'no_rows', plan: 'basic' })
    })
  })

  describe('row count check', () => {
    it('when fewer rows are scraped than the label says, saves the file first and then shows a warning alert', async () => {
      const { downloads, alerts, trackCalls } = await runExport({
        headers: ['Document ID', 'name'],
        rows: [
          ['u1', '"kim"'],
          ['u2', '"lee"'],
        ],
        totalLabel: '1 - 2 / 5',
      })

      // The check is a warning, not a failure. The file always goes out first.
      expect(downloads).toHaveLength(1)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(
        'Exported 2 of 5 rows. Some pages may have been skipped — please try exporting again.',
      )
      expect(trackCalls.at(0)?.props).toMatchObject({
        count_expected: 5,
        count_missing: 3,
        integrity: 'rows_missing',
      })
    })

    // Until 2026-09-06 this case was pinned as 'the check is off and there is no warning'. That was the bug: the label
    // of the English console has exactly this form, so users outside Korea were getting files with whole pages missing,
    // without a warning. It is now checked just like the ko label.
    it("the check also runs for the English label '1 - 2 of 5' and shows the warning", async () => {
      const { downloads, alerts, trackCalls } = await runExport({
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
        totalLabel: '1 - 2 of 5',
      })

      expect(downloads).toHaveLength(1)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(
        'Exported 1 of 5 rows. Some pages may have been skipped — please try exporting again.',
      )
      expect(trackCalls.at(0)?.props).toMatchObject({ count_expected: 5, count_missing: 4 })
    })

    // For a label without a total, the check is still off. Reading the end value 2 as the total row count would put a
    // wrong number into telemetry on every export, and that is worse than not being able to read it.
    it("for the label '1 - 2' without a total, the check is off and there is no warning", async () => {
      const { downloads, alerts, trackCalls } = await runExport({
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
        totalLabel: '1 - 2',
      })

      expect(downloads).toHaveLength(1)
      expect(alerts).not.toHaveBeenCalled()
      // The cache is empty, so there is a noCache and it is cache_miss. That wins over total_unreadable: 'restoring
      // failed' is worse for the file than 'could not check'.
      expect(trackCalls.at(0)?.props).toMatchObject({
        count_expected: null,
        count_missing: 0,
        integrity: 'cache_miss',
      })
    })

    // The counterpart of the case above with only the cache miss taken away. Nothing bad is signaled, but the label
    // could not be read: the state that is **the only reason unverified exists**. With a boolean, this would have
    // collapsed into ok.
    it('when nothing bad is signaled but the total cannot be read, it is total_unreadable, not ok', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim' } }))

      const { downloads, alerts, trackCalls } = await runExport({
        scopeName: 'users',
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
        totalLabel: '1 - 1',
      })

      expect(downloads).toHaveLength(1)
      expect(alerts).not.toHaveBeenCalled()
      expect(trackCalls.at(0)?.props).toMatchObject({
        count_expected: null,
        count_missing: 0,
        count_noCache: 0,
        count_partial: 0,
        integrity: 'total_unreadable',
      })
    })

    it('no warning either when there is no label element at all', async () => {
      const { downloads, alerts, trackCalls } = await runExport({
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
      })

      expect(downloads).toHaveLength(1)
      expect(alerts).not.toHaveBeenCalled()
      expect(trackCalls.at(0)?.props).toMatchObject({ count_expected: null, count_missing: 0 })
    })

    it("known bug: when more is scraped than the label ('1 - 1 / 1') says, count_missing is sent as a negative number without a warning", async () => {
      // The check only looks at missingCount > 0. A failure that scrapes the same page twice (too many rows) passes
      // without a warning, and count_missing: -1 goes to telemetry as is.
      const { downloads, alerts, trackCalls } = await runExport({
        headers: ['Document ID', 'name'],
        rows: [
          ['u1', '"kim"'],
          ['u2', '"lee"'],
        ],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(1)
      expect(alerts).not.toHaveBeenCalled()
      expect(trackCalls.at(0)?.props).toMatchObject({ count_table: 2, count_expected: 1, count_missing: -1 })
    })
  })

  describe('scrape failure', () => {
    it("without a paginator, shows alert('fail to export') and the export event carries success: false and 'Error: no prev button'", async () => {
      const trackCalls = stubBackground({ license: null })
      setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
      // The console DOM is not rendered. checkMovableTo('prev') does not find the button and throws.

      const downloads = captureDownloads()
      const alerts = spyAlert()
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const hook = await renderFirestoreHook()

      await act(async () => {
        await hook.current().onExport({ format: 'csv' })
      })
      await flushAsync()
      await hook.unmount()

      expect(alerts).toHaveBeenCalledExactlyOnceWith('fail to export')
      expect(downloads).toHaveLength(0)
      // The head of happy-dom has no account meta, so accountEmail is null (the identity flow is in
      // useApp.identity.test.ts).
      // Before 2026-09-13 this was an `error` event with just a message. It is now the failure path of the same export
      // event.
      expect(trackCalls).toEqual([
        {
          event: 'export',
          props: {
            ...LANG,
            success: false,
            failure_reason: 'Error: no prev button',
            plan: 'basic',
            screen: 'firestore',
            format: 'csv',
            // 'q1' is not the grammar of the console, so the query is not sent, only that it could not be read.
            query: '',
            query_unread: true,
            scopeType: 'collection',
            scopeName: 'users',
            licensed: false,
            license_id: null,
            isTrial: false,
            // INFO: Added 2026-09-23. true only for an export streamed to a file: it separates, in the event, the path
            // that opened the save dialog from the path that makes a Blob all at once as before.
            stream: false,
            csv_flatten: false,
            json_layout: null,
            csv_delimiter: 'comma',
            document_path: false,
            document_times: false,
            timestamp_format: null,
            reference_format: null,
            json_types: false,
            duration: expect.any(Number),
          },
          accountEmail: null,
        },
      ])
      expect(log).toHaveBeenCalled()
    })
  })

  describe('license undefined (the background never answers)', () => {
    it('onExport returns immediately, without a scrape, download, alert or track', async () => {
      const trackCalls = stubBackground({ neverResolveLicense: true })
      setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
      // There is no console DOM, so an attempted scrape would have shown the 'fail to export' alert.

      const downloads = captureDownloads()
      const alerts = spyAlert()
      const hook = await renderFirestoreHook()

      expect(hook.current().license).toBeUndefined()

      await act(async () => {
        await hook.current().onExport({ format: 'csv' })
      })
      await flushAsync()

      expect(alerts).not.toHaveBeenCalled()
      expect(downloads).toHaveLength(0)
      expect(trackCalls).toHaveLength(0)
      expect(hook.current().isExporting).toBe(false)

      await hook.unmount()
    })
  })

  describe('format json', () => {
    it('saves as firexport_<unix>.json, and JSON.parse gives the DOM rows as they are', async () => {
      const { downloads } = await runExport({
        format: 'json',
        headers: ['Document ID', 'name', 'age'],
        rows: [
          ['u1', '"kim"', '30'],
          ['u2', '"lee"', '40'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      expect(downloads).toHaveLength(1)

      const json = downloadAt(downloads, 0)
      expect(json.filename).toMatch(/^firexport_\d+\.json$/)

      const text = await json.blob.text()
      expect(JSON.parse(text)).toEqual([
        { 'Document ID': 'u1', name: 'kim', age: 30 },
        { 'Document ID': 'u2', name: 'lee', age: 40 },
      ])
    })
  })

  describe("track('export') payload", () => {
    it('pins the whole payload of one basic export', async () => {
      const { trackCalls } = await runExport({
        query: '1|WH|1|3/age|GT|NUM|2/20',
        scopeName: 'users',
        headers: ['Document ID', 'name', 'age'],
        rows: [
          ['u1', '"kim"', '30'],
          ['u2', '"lee"', '40'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      expect(trackCalls).toHaveLength(1)
      expect(trackCalls.at(0)?.event).toBe('export')
      expect(trackCalls.at(0)?.props).toEqual({
        ...LANG,
        success: true,
        plan: 'basic',
        screen: 'firestore',
        count_table: 2,
        count_expected: 2,
        count_missing: 0,
        count_cache: 0,
        // The cache lookup runs for basic too, so the miss count goes up to the number of rows.
        count_noCache: 2,
        count_partial: 0,
        count_absentField: 0,
        // 2 cache misses, so it is cache_miss. basic does not write the cache to the file, but the verdict does not
        // depend on the plan. To look at them separately, use plan/licensed/isTrial, sent in the same event.
        integrity: 'cache_miss',
        // The verdict is not ok, so samples are attached. The cache is empty and there is no document to pair with, so
        // both are not_cached.
        integrity_samples: [
          { index: 0, cause: 'not_cached', id_dom: '"u1"', id_read: '"u1"', id_cached: null },
          { index: 1, cause: 'not_cached', id_dom: '"u2"', id_read: '"u2"', id_cached: null },
        ],
        integrity_causes: { not_cached: 2 },
        // No row has a cached document, so no cell was compared. It is 0, but that means "0 rows to compare", not "not
        // measured".
        advanced_diff_cells: 0,
        advanced_diff_rows: 0,
        advanced_diff_columns: 0,
        advanced_diff_kinds: [],
        hidden_fields: 0,
        columns_hidden: 0,
        format: 'csv',
        licensed: false,
        license_id: null,
        duration: expect.any(Number),
        query: '1|WH|1|3/age|GT|NUM|2/00',
        scopeType: 'collection',
        scopeName: 'users',
        isTrial: false,
        stream: false,
        csv_flatten: false,
        json_layout: null,
        csv_delimiter: 'comma',
        document_path: false,
        document_times: false,
        timestamp_format: null,
        reference_format: null,
        json_types: false,
      })
    })

    it('pins the whole payload of one advanced export: the license as `licensed` and `license_id`, and a mix of counts', async () => {
      // The counterpart of the test that pins the basic payload. u1 is fully cached, u2 partially (no age) and u3 is a
      // miss, so that none of count_cache/count_noCache/count_partial is 0.
      //
      // '/other/zzz' is an entry of a collection that is not in the table, and '/users/u1/posts/p1' is an entry of a
      // subcollection under the scope. Since 2026-09-08 count_cache is the number of documents **directly under the
      // current scope**: the cache is no longer cleared when the URL changes, so the size of the whole store has
      // nothing to do with the collection being viewed.
      // Neither is counted. The value equals the number of rows matched with the table (2), but that is a coincidence.
      // A users document that is in the cache but not in the table is counted too (the case 'documents in the cache but
      // not in the table' below).
      extendDocumentById(
        cachedDocuments({
          [key('users/u1')]: { name: 'kim-cached', age: 31 },
          [key('users/u2')]: { name: 'lee-cached' },
          [key('users/u1/posts/p1')]: { title: 'nested' },
          [key('other/zzz')]: { unrelated: true },
        }),
      )

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        query: '1|WH|1|3/age|GT|NUM|2/20',
        scopeName: 'users',
        headers: ['Document ID', 'name', 'age'],
        rows: [
          ['u1', '"kim"', '30'],
          ['u2', '"lee"', '40'],
          ['u3', '"park"', '50'],
        ],
        totalLabel: '1 - 3 / 3',
      })

      // The payload when two files, CSV + error txt, went out because of the u3 miss.
      expect(downloads).toHaveLength(2)

      expect(trackCalls).toHaveLength(1)
      expect(trackCalls.at(0)?.event).toBe('export')
      expect(trackCalls.at(0)?.props).toEqual({
        ...LANG,
        success: true,
        plan: 'advanced',
        screen: 'firestore',
        count_table: 3,
        count_expected: 3,
        count_missing: 0,
        count_cache: 2,
        count_noCache: 1,
        count_partial: 1,
        count_absentField: 0,
        // The cache miss of u3 is more serious than the partial merge of u2. Only one reason is chosen.
        integrity: 'cache_miss',
        // The sample is also the row of that verdict: not the first row (u1) but u3, which missed. There is no
        // unclaimed document within the scope to pair it with.
        integrity_samples: [{ index: 2, cause: 'not_cached', id_dom: '"u3"', id_read: '"u3"', id_cached: null }],
        integrity_causes: { not_cached: 1 },
        // name and age of u1 and name of u2 were replaced by cache values. age of u2 is not in the cache and keeps its
        // DOM value, and u3 has no cache, so it is not compared.
        advanced_diff_cells: 3,
        advanced_diff_rows: 2,
        advanced_diff_columns: 2,
        advanced_diff_kinds: ['other', 'string'],
        hidden_fields: 0,
        columns_hidden: 0,
        format: 'csv',
        licensed: true,
        license_id: 4242,
        duration: expect.any(Number),
        query: '1|WH|1|3/age|GT|NUM|2/00',
        scopeType: 'collection',
        scopeName: 'users',
        isTrial: false,
        stream: false,
        csv_flatten: false,
        json_layout: null,
        csv_delimiter: 'comma',
        document_path: false,
        document_times: false,
        timestamp_format: 'iso',
        reference_format: 'name',
        json_types: false,
      })
    })

    // This is a regression test (2026-09-17). These numbers show whether the files of the two plans really differ. For
    // a basic file, where the console display goes out as is, they count the cells that would have been different on
    // advanced. The file itself still has the DOM values.
    it('basic also sends advanced_diff_*: the file has DOM values, and the timestamp and reference cells would have differed on advanced', async () => {
      extendDocumentById(
        cachedDocuments({
          [key('orders/o1')]: {
            createdAt: '2026-08-24T04:16:09Z',
            owner: 'projects/demo/databases/(default)/documents/users/u1',
            total: 30,
          },
          [key('orders/o2')]: {
            createdAt: '2026-08-25T04:16:09Z',
            owner: 'projects/demo/databases/(default)/documents/users/u2',
            total: 40,
          },
        }),
      )

      const { downloads, trackCalls } = await runExport({
        scopeName: 'orders',
        headers: ['Document ID', 'createdAt', 'owner', 'total'],
        rows: [
          ['o1', '2026년 8월 24일 오후 1시 16분 9초 UTC+9', '/users/u1', '30'],
          ['o2', '2026년 8월 25일 오후 1시 16분 9초 UTC+9', '/users/u2', '40'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      const csv = await downloadAt(downloads, 0).blob.text()
      expect(csv).toContain('2026년 8월 24일 오후 1시 16분 9초 UTC+9')
      expect(csv).not.toContain('2026-08-24T04:16:09Z')

      expect(trackCalls.at(0)?.props).toMatchObject({
        plan: 'basic',
        integrity: 'ok',
        advanced_diff_cells: 4,
        advanced_diff_rows: 2,
        advanced_diff_columns: 2,
        advanced_diff_kinds: ['reference', 'timestamp'],
      })
    })

    // This is a regression test (2026-09-21). The same cells are shown to basic users in a card (ui/ExportNotice.tsx).
    // This is the evidence for what the card says, so the cells must be the same as in the event's number, and the
    // example must be a real value from the user's own file.
    describe('exportDiff: the summary passed to the card', () => {
      const ORDERS = {
        [key('orders/o1')]: {
          createdAt: '2026-08-24T04:16:09Z',
          owner: 'projects/demo/databases/(default)/documents/users/u1',
          total: 30,
        },
        [key('orders/o2')]: {
          createdAt: '2026-08-25T04:16:09Z',
          owner: 'projects/demo/databases/(default)/documents/users/u2',
          total: 40,
        },
      }
      const HEADERS = ['Document ID', 'createdAt', 'owner', 'total']
      const ROWS = [
        ['o1', '2026년 8월 24일 오후 1시 16분 9초 UTC+9', '/users/u1', '30'],
        ['o2', '2026년 8월 25일 오후 1시 16분 9초 UTC+9', '/users/u2', '40'],
      ]

      it('for basic it has the number of cells per kind and both values of the first cell, and the number equals advanced_diff_cells of the event', async () => {
        extendDocumentById(cachedDocuments(ORDERS))

        const { trackCalls, exportDiff } = await runExport({ scopeName: 'orders', headers: HEADERS, rows: ROWS })

        expect(exportDiff).toEqual({
          cells: 4,
          groups: [
            {
              kind: 'timestamp',
              cells: 2,
              columns: ['createdAt'],
              example: {
                column: 'createdAt',
                basic: '2026년 8월 24일 오후 1시 16분 9초 UTC+9',
                advanced: '2026-08-24T04:16:09Z',
              },
            },
            {
              kind: 'reference',
              cells: 2,
              columns: ['owner'],
              example: {
                column: 'owner',
                basic: '/users/u1',
                advanced: 'projects/demo/databases/(default)/documents/users/u1',
              },
            },
          ],
          // No fields are missing because the console did not render them (2026-10-10, ui/ExportNotice.tsx).
          hiddenFields: [],
        })
        expect(trackCalls.at(0)?.props.advanced_diff_cells).toBe(exportDiff?.cells)
      })

      it('null for advanced, since the file already has those values', async () => {
        extendDocumentById(cachedDocuments(ORDERS))

        const { exportDiff } = await runExport({ license: LICENSE, scopeName: 'orders', headers: HEADERS, rows: ROWS })

        expect(exportDiff).toBeNull()
      })

      it('null for basic too when no cell differs', async () => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim' } }))

        const { exportDiff } = await runExport({ headers: ['Document ID', 'name'], rows: [['u1', '"kim"']] })

        expect(exportDiff).toBeNull()
      })

      it('null when the export fails', async () => {
        const { exportDiff } = await runExport({ headers: ['Document ID', 'name'], rows: [] })

        expect(exportDiff).toBeNull()
      })
    })

    it('count_cache is the number of documents under the scope, so it also counts documents in the cache but not in the table', async () => {
      // A document the console received live may not be in the query result (a query with a filter). It is not matched,
      // but it is a document of the same collection, so it goes into count_cache: this value is "the number the console
      // fetched".
      extendDocumentById(
        cachedDocuments({
          [key('users/u1')]: { name: 'kim-cached' },
          [key('users/u9')]: { name: 'not-in-table' },
        }),
      )

      const { trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
        totalLabel: '1 - 1 / 1',
      })

      expect(trackCalls.at(0)?.props).toMatchObject({ count_table: 1, count_cache: 2, count_noCache: 0 })
    })

    it('entries of another database are dropped at export time and do not go into count_cache either', async () => {
      // The cache is no longer cleared when the URL changes (header comment of store.ts). Export is the only place that
      // drops documents of another database, and it keeps only the ones with the same prefix as the project/database of
      // the URL.
      const otherDatabase = 'projects/demo/databases/analytics/documents/users/u1'
      const otherProject = 'projects/other/databases/(default)/documents/users/u1'

      extendDocumentById(
        cachedDocuments({
          [key('users/u1')]: { name: 'kim-cached' },
          [otherDatabase]: { name: 'analytics-cached' },
          [otherProject]: { name: 'other-cached' },
        }),
      )

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
        totalLabel: '1 - 1 / 1',
      })

      expect(downloads).toHaveLength(1)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","kim-cached"`)
      expect(trackCalls.at(0)?.props).toMatchObject({ count_cache: 1, count_noCache: 0 })
    })

    it('count_cache of collection_group counts only documents whose parent collection id is scopeName', async () => {
      extendDocumentById(
        cachedDocuments({
          [key('users/u1/posts/p1')]: { title: 'a' },
          [key('users/u2/posts/p2')]: { title: 'b' },
          [key('posts/top')]: { title: 'c' },
          [key('users/u1')]: { name: 'not a post' },
          [key('users/u1/comments/c1')]: { body: 'other group' },
        }),
      )

      const { trackCalls } = await runExport({
        license: LICENSE,
        scopeType: 'collection_group',
        scopeName: '/posts',
        headers: ['Document ID', 'title'],
        rows: [['/users/u1/posts/p1', '"dom"']],
        totalLabel: '1 - 1 / 1',
      })

      expect(trackCalls.at(0)?.props).toMatchObject({ count_table: 1, count_cache: 3, count_noCache: 0 })
    })
  })

  describe('integrity sample: only when integrity is not ok, with the rows of that verdict', () => {
    // No row and no document is ever sent (2026-12-23): `VALUE_PROPS` are the names they went under until then. The first
    // row (sample_row) and its cached document (sample_document) used to be sent always, whatever the verdict. The change came from an investigation on 2026-09-10 where the missing row was not the first one, so the
    // cause could not be found. The classification of causes itself is pinned as a pure function by
    // util.integritySample.test.ts, and this only checks what the hook passes.
    const SAMPLE_PROPS = ['integrity_samples', 'integrity_causes']
    const VALUE_PROPS = ['integrity_row', 'integrity_document', 'sample_row', 'sample_document']

    it('sends no sample at all when ok', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-cached' } }))

      const { trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
        totalLabel: '1 - 1 / 1',
      })

      const props = trackCalls.at(0)?.props ?? {}

      expect(props.integrity).toBe('ok')
      for (const name of [...SAMPLE_PROPS, ...VALUE_PROPS]) {
        expect(Object.hasOwn(props, name), name).toBe(false)
      }
    })

    it("'000111' finds the cache as the original string (regression)", async () => {
      // The Document ID of "000111", a numeric ID with leading zeros, used to be read as 111 and did not find the
      // cache.
      extendDocumentById(cachedDocuments({ [key('users/000111')]: { code: '000111' } }))

      const { downloads, trackCalls } = await runExport({
        license: LICENSE,
        format: 'json',
        headers: ['Document ID', 'code'],
        rows: [[' 000111 ', '"000111"']],
        totalLabel: '1 - 1 / 1',
      })

      await expect(downloadAt(downloads, 0).blob.text().then(JSON.parse)).resolves.toEqual([
        { 'Document ID': '000111', code: '000111' },
      ])
      expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'ok', count_noCache: 0 })
    })

    it("an ID with a trailing space ('186 ') also finds the cache as the original text, stripping only the one template space the console puts on each side (regression)", async () => {
      // Measured (2026-09-10): textContent of the console's Document ID cell is ' ' + ID + ' '. '186 ' is rendered as '
      // 186 '. innerText.trim() used to return '186', which did not find the cache.
      extendDocumentById(cachedDocuments({ [key('users/186 ')]: { n: 1 }, [key('users/u2')]: { n: 2 } }))

      const { trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'n'],
        rows: [
          [' 186  ', '1'],
          [' u2 ', '2'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'ok', count_noCache: 0 })
    })

    it('when an ID with a space is missed in a table with a broken template, the sample gives the cause as id_text, together with the original text and its pair', async () => {
      // The case where the console starts rendering without the template spaces (bare cells in the fake DOM).
      // scrapTable falls back to innerText.trim(), and in that table only '186 ' is cut to '186' and missed.
      extendDocumentById(cachedDocuments({ [key('users/186 ')]: { n: 1 }, [key('users/u2')]: { n: 2 } }))

      const { trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'n'],
        rows: [
          [' 186  ', '1'],
          ['u2', '2'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      expect(trackCalls.at(0)?.props).toMatchObject({
        integrity: 'cache_miss',
        integrity_samples: [{ index: 0, cause: 'id_text', id_dom: '" 186  "', id_read: '"186"', id_cached: '"186 "' }],
        integrity_causes: { id_text: 1 },
      })
    })

    it.each([
      ['basic', null],
      ['advanced', LICENSE],
    ] as const)(
      'a document field named Document ID does not take the place of the ID, in the file or in the event: %s',
      async (_plan, license) => {
        extendDocumentById(cachedDocuments({ [key('users/u1')]: { 'Document ID': 'jane@x.y', name: 'kim' } }))

        const { downloads, trackCalls } = await runExport({
          license,
          format: 'json',
          headers: ['Document ID', 'Document ID', 'name'],
          rows: [[' u1 ', '"jane@x.y"', '"kim"']],
          totalLabel: '1 - 1 / 1',
        })

        await expect(downloadAt(downloads, 0).blob.text().then(JSON.parse)).resolves.toEqual([
          { 'Document ID': 'u1', name: 'kim' },
        ])
        expect(trackCalls.at(0)?.props).toMatchObject({ integrity: 'ok', columns_hidden: 0 })
        expect(JSON.stringify(trackCalls)).not.toContain('jane')
      },
    )

    it('for cache_partial, sends the names of the columns that were not in the cache and of the cached fields, not the values', async () => {
      extendDocumentById(
        cachedDocuments({
          [key('users/u1')]: { name: 'kim-cached', age: 31 },
          [key('users/u2')]: { name: 'lee-cached' },
        }),
      )

      const { trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name', 'age'],
        rows: [
          ['u1', '"kim"', '30'],
          ['u2', '"lee"', '40'],
        ],
        totalLabel: '1 - 2 / 2',
      })

      const props = trackCalls.at(0)?.props ?? {}

      expect(props).toMatchObject({
        integrity: 'cache_partial',
        integrity_samples: [{ index: 1, id_read: '"u2"', keys: '["age"]', cached_keys: '["name"]' }],
      })
      expect(Object.hasOwn(props, 'integrity_causes')).toBe(false)

      for (const name of VALUE_PROPS) {
        expect(Object.hasOwn(props, name), name).toBe(false)
      }

      expect(JSON.stringify(props)).not.toMatch(/lee|kim|30|31|40/)
    })

    it('for rows_missing, sends the page records instead of rows, and it is a legitimate drop when the number of dropped rows equals the shortfall', async () => {
      // scrapTable drops one row whose cells are all empty, so there is one row fewer than the label (3).
      const { trackCalls } = await runExport({
        headers: ['Document ID', 'name'],
        rows: [
          ['u1', '"kim"'],
          ['', ''],
          ['u3', '"park"'],
        ],
        totalLabel: '1 - 3 / 3',
      })

      const props = trackCalls.at(0)?.props ?? {}

      expect(props).toMatchObject({
        integrity: 'rows_missing',
        count_missing: 1,
        integrity_samples: [{ label: '"1 - 3 / 3"', rows: 2, dropped: 1 }],
      })
    })

    it('for total_unreadable, the label in the page records is the cause itself, and null when there is no label at all', async () => {
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-cached' } }))

      const { trackCalls } = await runExport({
        license: LICENSE,
        headers: ['Document ID', 'name'],
        rows: [['u1', '"kim"']],
      })

      expect(trackCalls.at(0)?.props).toMatchObject({
        integrity: 'total_unreadable',
        integrity_samples: [{ label: null, rows: 1, dropped: 0 }],
      })
    })
  })

  describe('license bootstrap failure (the background answers with an { error } envelope)', () => {
    it('known bug: requestGetLicense throws, so setLicense is never called and onExport becomes a silent no-op', async () => {
      // The async IIFE of the mount effect dies at the first await. There is no catch, so setLicense is never called
      // and license stays undefined → the first guard of onExport always returns early.
      // The user gets no signal: no alert, no track, no file.
      const trackCalls = stubBackground({ licenseError: 'license backend down' })
      setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
      // The console DOM is rendered properly, to pin that the cause of the no-op is the guard and not a scrape failure.
      renderConsolePage({ headers: ['Document ID', 'name'], rows: [['u1', '"kim"']], totalLabel: '1 - 1 / 1' })

      const downloads = captureDownloads()
      const alerts = spyAlert()

      // Measured: nothing catches the rejection of the IIFE, so it reaches unhandledRejection of process. Left as is,
      // vitest (4.1.11) reports it as "Unhandled Rejection": all 30 tests are shown in green, but the runner exits 1
      // with Errors 1 (confirmed by running it). Also measured: vitest has one listener of its own on process, but if
      // we add another one, it does not report rejections during that time. So the vitest side is left alone, only our
      // listener is added to absorb the rejection, and finally removes only ours so that it does not leak into other
      // tests.
      const absorbed: unknown[] = []
      const absorb = (reason: unknown) => {
        absorbed.push(reason)
      }
      process.on('unhandledRejection', absorb)

      try {
        const hook = await renderFirestoreHook()

        expect(hook.current().license).toBeUndefined()

        await act(async () => {
          await hook.current().onExport({ format: 'csv' })
        })
        await flushAsync()

        expect(hook.current().isExporting).toBe(false)

        await hook.unmount()
      } finally {
        process.removeListener('unhandledRejection', absorb)
      }

      // There is exactly one rejection: when the first requestGetLicense throws, requestGetValidatedLicense is never
      // called.
      expect(absorbed).toHaveLength(1)
      expect(absorbed[0]).toBeInstanceOf(Error)
      expect((absorbed[0] as Error).message).toBe('license backend down')

      expect(downloads).toHaveLength(0)
      expect(alerts).not.toHaveBeenCalled()
      expect(trackCalls).toHaveLength(0)
    })
  })

  describe('two-step license answer (getLicense → getValidatedLicense)', () => {
    it('falls to basic when getLicense gives a license but getValidatedLicense is null', async () => {
      // The scenario where server validation failed and the background deleted the key. The effect overwrites
      // setLicense(license) with setLicense(null) right after it, so later exports go out with the basic file name and
      // DOM values even when there is a cache.
      extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'cached' } }))

      const trackCalls = stubBackground({ license: LICENSE, validatedLicense: null })
      setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
      renderConsolePage({ headers: ['Document ID', 'name'], rows: [['u1', '"dom"']], totalLabel: '1 - 1 / 1' })

      const downloads = captureDownloads()
      spyAlert()
      const hook = await renderFirestoreHook()

      expect(hook.current().license).toBeNull()

      await act(async () => {
        await hook.current().onExport({ format: 'csv' })
      })
      await flushAsync()
      await hook.unmount()

      expect(downloads).toHaveLength(1)

      const csv = downloadAt(downloads, 0)
      expect(csv.filename).toMatch(/^firexport_\d+\.csv$/)
      await expect(csv.blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","dom"`)

      expect(trackCalls.at(0)?.props).toMatchObject({ licensed: false, license_id: null })
    })
  })

  describe('reentry', () => {
    it('known bug: calling onExport twice in a row without await downloads twice, because there is no guard at the hook level', async () => {
      // onExport only checks license === undefined and does not look at isExporting. The only real protection is the
      // CSS overlay (.background.active) that App.tsx puts over the screen during isExporting, and happy-dom does not
      // implement CSS layout or pointer blocking, so that protection cannot be proven here.
      // This only pins the behavior at the hook level: each of the two calls scrapes and saves its own file.
      const trackCalls = stubBackground({ license: null })
      setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
      renderConsolePage({ headers: ['Document ID', 'name'], rows: [['u1', '"kim"']], totalLabel: '1 - 1 / 1' })

      const downloads = captureDownloads()
      const alerts = spyAlert()
      const hook = await renderFirestoreHook()

      await act(async () => {
        const { onExport } = hook.current()
        await Promise.all([onExport({ format: 'csv' }), onExport({ format: 'csv' })])
      })
      await flushAsync()
      await hook.unmount()

      expect(downloads).toHaveLength(2)
      expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.csv$/)
      expect(downloadAt(downloads, 1).filename).toMatch(/^firexport_\d+\.csv$/)
      await expect(downloadAt(downloads, 0).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","kim"`)
      await expect(downloadAt(downloads, 1).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","kim"`)

      // track('export') is also sent twice.
      expect(trackCalls).toHaveLength(2)
      expect(alerts).not.toHaveBeenCalled()
    })
  })
})
