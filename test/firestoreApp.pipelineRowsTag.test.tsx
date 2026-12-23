/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { FirestoreApp } from '../entrypoints/app.content/firestore/App'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import type { ExportSurface } from '../entrypoints/app.content/firestore/useApp'
import { flushAsync, renderEditorPage, setConsoleUrl, stubBackground } from './helpers/firestoreApp'

// **This is a regression test.** The `Types` tag in the Export menu says that "type-preserving JSON applies to this
// file" (tagsFor of firestore/App.tsx). When the editor's last run came from the console's display cells (2026-12-14:
// the console's new run request, `isFromCells` of pipeline.ts), the export does not produce type-preserving JSON
// (useApp.pipelineRows.test.ts), so the tag must not appear either; if it did, the menu would say something different
// from the file.
//
// Runs change without notifying us, so the menu re-reads the run record at a short interval
// (usePipelineRunFromCells.ts). That is why the tests wait for that interval.

const LICENSE = { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 }
const PROJECT = 'firexport-test'
const NATIVE_DB = `projects/${PROJECT}/databases/enerprise-mode`

let root: Root
let container: HTMLDivElement

function fixtureText(path: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/${path}`), 'utf8')
}

function seedRows(database = NATIVE_DB) {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: JSON.parse(fixtureText('stream-pipeline-rows/native-fx-types.request.json')).variables
        .structuredPipeline,
      firestorePipelineText: fixtureText('stream-pipeline-rows/native-fx-types.response.json'),
      firestorePipelineRows: true,
    },
    {} as any,
  )
}

function seedOld() {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: NATIVE_DB,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: fixtureText('execute-pipeline/native-fx-types.request.json'),
      firestorePipelineText: fixtureText('execute-pipeline/native-fx-types.response.json'),
    },
    {} as any,
  )
}

async function renderApp(surface: ExportSurface) {
  await act(async () => {
    root.render(<FirestoreApp surface={surface} />)
  })

  await flushAsync()
}

async function waitForPoll() {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 600))
  })
}

function tagsOf(label: string) {
  const button = Array.from(container.querySelectorAll('.dropdown button.secondary')).find(
    (item) => item.firstChild?.textContent === label,
  )

  return Array.from(button?.querySelectorAll('.tag') ?? []).map((tag) => tag.textContent)
}

beforeEach(async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())
  fakeBrowser.reset()
  resetPipelineRuns()

  await fakeBrowser.storage.local.set({ exportOptions: { jsonTypes: true, documentPath: true } })
  stubBackground({ license: LICENSE })
  setConsoleUrl({
    project: PROJECT,
    database: 'enerprise-mode',
    dataPath: '/~2Ffx_types',
    view: 'editor-view',
    query: null,
  })
  renderEditorPage({ fields: ['v'], rows: [['"/fx_types/t04_int"', '42']], totalLabel: '1~23/23' })

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
  vi.unstubAllGlobals()
})

describe("the editor's Export menu: the type-preserving JSON tag", () => {
  it('when the last run came from cells, Types is not shown and the tag that applies to that file (Path) is', async () => {
    seedRows()

    await renderApp('pipeline')

    expect(tagsOf('Export to JSON')).toEqual(['Path'])
    expect(tagsOf('Export to CSV')).toEqual(['Path'])
  })

  it('the tag follows the run: Types before any run, none after a run that came from cells', async () => {
    await renderApp('pipeline')

    expect(tagsOf('Export to JSON')).toEqual(['Types'])

    seedRows()
    await waitForPoll()

    expect(tagsOf('Export to JSON')).toEqual(['Path'])
  })

  it('Types is shown for a run of the old request, which gives type-preserving JSON', async () => {
    seedOld()

    await renderApp('pipeline')

    expect(tagsOf('Export to JSON')).toEqual(['Types'])
  })

  it('a run of another database does not belong to this screen', async () => {
    seedRows(`projects/${PROJECT}/databases/enter-mongo`)

    await renderApp('pipeline')

    expect(tagsOf('Export to JSON')).toEqual(['Types'])
  })

  it("the query builder's menu ignores the editor's runs", async () => {
    seedRows()

    await renderApp('query-builder')

    expect(tagsOf('Export to JSON')).toEqual(['Types'])
  })
})
