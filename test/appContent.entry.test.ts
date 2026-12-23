/** @vitest-environment happy-dom */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { setConsoleUrl } from './helpers/firestoreApp'
import { plainCache } from './helpers/cache'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// This is a characterization test. entrypoints/app.content/index.ts is the content script entrypoint injected into the
// Firebase Console. It pins the four strands of wiring that main() sets up, exactly as they behave now:
// DOMContentLoaded → delegation to the mount gates (app, panel hint), the hookup of wxt:locationchange through
// ctx.addEventListener, the exception boundary of the window 'message' listener, and the advanced initialization that
// ends in an alert when injectScript fails. See the header comment of util.csv.test.ts. Only these are regression
// tests: the describes 'wxt location watcher patch: does not notify before the commit' and 'page_view'; from 2026-09-29
// the describe 'window message listener boundary: the Authentication users receiver' and the ninth of GATES(); from
// 2026-09-30 the tenth and eleventh gates and the describe 'window message listener boundary: the Firestore indexes
// receiver'; from 2026-10-12 the twelfth gate (the import icon of a Panel view collection); and from 2026-10-20 the
// describe 'window message listener boundary: the query builder runQuery receiver'.
//
// Note that the mock target is not '#imports' (see the header comment of checkAndRender.gate.test.ts). The real source
// of injectScript is 'wxt/utils/inject-script', as .wxt/types/imports-module.d.ts tells. defineContentScript returns
// the definition object as is (like defineUnlistedScript in interceptor.patch.test.ts), so it is called as
// default.main(ctx).
//
// './firestore' is not replaced as a whole. Only the checkAndRender submodule becomes a vi.fn, and saveFirestoreData is
// the real one: the message listener boundary is only verified end to end when the real saveFirestoreData throws (real
// all the way to the store). Replacing the index through importOriginal does not work, as measured: importActual built
// the saveData→store graph anew as a copy outside the registry, so the store the test imported and the store the entry
// used were different instances. Because of the module state at the top of saveData, every case gets fresh modules with
// vi.resetModules() + dynamic import (the pattern of saveData.chunks.test.ts).
//
// happy-dom has no window.alert at all, so vi.stubGlobal plants one. Also, happy-dom's window/document are shared
// within a test file, so unless afterEach removes the listeners that main() added, the listener of an earlier case
// (holding an old module instance) also receives the postMessage of the next case. addEventListener is spied on, and
// what it added is undone.

const mocks = vi.hoisted(() => ({
  injectScript: vi.fn(),
  checkAndRenderFirestoreApp: vi.fn(),
  checkAndRenderFirestorePanelDoc: vi.fn(),
  checkAndRenderFirestorePanelGoTo: vi.fn(),
  checkAndRenderFirestorePanelListFields: vi.fn(),
  checkAndRenderFirestorePipelineApp: vi.fn(),
  checkAndRenderFirestoreEditorBuilder: vi.fn(),
  checkAndRenderFirestoreReadMeterTab: vi.fn(),
  checkAndRenderAuthUsersApp: vi.fn(),
  checkAndRenderFirestoreRulesApp: vi.fn(),
  checkAndRenderFirestoreIndexesApp: vi.fn(),
  checkAndRenderFirestoreQueryInsightsApp: vi.fn(),
  checkAndRenderFirestorePanelImport: vi.fn(),
  checkAndRenderFirestoreQueryExplain: vi.fn(),
  checkAndRenderFirestoreQuickQuery: vi.fn(),
  checkAndRenderFirestoreChart: vi.fn(),
  checkAndRenderFirestoreJsQuery: vi.fn(),
  startQuickQueryPanel: vi.fn(),
  noteQueryExplain: vi.fn(),
}))

vi.mock('wxt/utils/inject-script', () => ({
  injectScript: mocks.injectScript,
}))

vi.mock('../entrypoints/app.content/firestore/checkAndRender', () => ({
  checkAndRenderFirestoreApp: mocks.checkAndRenderFirestoreApp,
  checkAndRenderFirestorePanelDoc: mocks.checkAndRenderFirestorePanelDoc,
  checkAndRenderFirestorePanelGoTo: mocks.checkAndRenderFirestorePanelGoTo,
  checkAndRenderFirestorePanelListFields: mocks.checkAndRenderFirestorePanelListFields,
  checkAndRenderFirestorePipelineApp: mocks.checkAndRenderFirestorePipelineApp,
  checkAndRenderFirestoreEditorBuilder: mocks.checkAndRenderFirestoreEditorBuilder,
  checkAndRenderFirestoreReadMeterTab: mocks.checkAndRenderFirestoreReadMeterTab,
  checkAndRenderFirestorePanelImport: mocks.checkAndRenderFirestorePanelImport,
  checkAndRenderFirestoreQueryExplain: mocks.checkAndRenderFirestoreQueryExplain,
}))

// The Export gate of Authentication > Users (2026-09-29, the ninth). Only the gate submodule is replaced, as on the
// firestore side. The `./auth` barrel is not mocked as a whole, so the fifth receiver, saveAuthUsers (auth/capture.ts),
// is the real one. Quick queries (2026-10-23): the gate of the query builder and editor buttons, and the click listener
// of the panel's filter card. Only the gate submodule is replaced.
vi.mock('../entrypoints/app.content/firestore/quickQuery/gate', () => ({
  checkAndRenderFirestoreQuickQuery: mocks.checkAndRenderFirestoreQuickQuery,
}))
vi.mock('../entrypoints/app.content/firestore/quickQuery/panelBar', () => ({
  startQuickQueryPanel: mocks.startQuickQueryPanel,
}))

vi.mock('../entrypoints/app.content/auth/checkAndRender', () => ({
  checkAndRenderAuthUsersApp: mocks.checkAndRenderAuthUsersApp,
}))

// The Export gate of Firestore > Rules (2026-09-30, the tenth). Only the gate submodule is replaced in the same way.
// This screen has no bridge receiver (it reads from the editor).
vi.mock('../entrypoints/app.content/rules/checkAndRender', () => ({
  checkAndRenderFirestoreRulesApp: mocks.checkAndRenderFirestoreRulesApp,
}))

// The Export gate of Firestore > Indexes (2026-09-30, the eleventh). Only the gate submodule is replaced in the same
// way. The `./indexes` barrel is not mocked as a whole, so the sixth receiver, saveFirestoreIndexes
// (indexes/capture.ts), is the real one.
vi.mock('../entrypoints/app.content/indexes/checkAndRender', () => ({
  checkAndRenderFirestoreIndexesApp: mocks.checkAndRenderFirestoreIndexesApp,
}))

// The Export gate of Firestore > Query insights (2026-11-09, the fourteenth). Only the gate submodule is replaced in
// the same way. The eighth receiver, saveQueryInsights (queryInsights/capture.ts), is the real one.
vi.mock('../entrypoints/app.content/queryInsights/checkAndRender', () => ({
  checkAndRenderFirestoreQueryInsightsApp: mocks.checkAndRenderFirestoreQueryInsightsApp,
}))

// The chart gate of query results (2026-12-15, the fifteenth, firestore/chart/gate.tsx). Only the gate submodule is
// replaced in the same way. This gate has no new receiver: it reads the run records written by the runQuery receiver
// and the editor receiver (queryRun.ts, pipeline.ts).
vi.mock('../entrypoints/app.content/firestore/chart/gate', () => ({
  checkAndRenderFirestoreChart: mocks.checkAndRenderFirestoreChart,
}))

// The gate of the Script screen (2026-12-16, the sixteenth, firestore/jsQuery/gate.tsx). Only the gate submodule is
// replaced in the same way. There is no new receiver: a run does not read the console's requests, the extension sends
// its own (jsQuery/runner.ts).
vi.mock('../entrypoints/app.content/firestore/jsQuery/gate', () => ({
  checkAndRenderFirestoreJsQuery: mocks.checkAndRenderFirestoreJsQuery,
}))

// The query explain store to which the runQuery receiver passes the same response (2026-10-22,
// firestore/queryExplain.ts). How an explain is read is covered by queryExplain.test.ts. Here the only questions are
// whether the receiver passes every element of the response, and whether filling the cache still works when that side
// throws.
vi.mock('../entrypoints/app.content/firestore/queryExplain', () => ({
  noteQueryExplain: mocks.noteQueryExplain,
}))

/**
 * All mount gates that the entry point calls on every URL change. On 2026-09-23 they went from three to four (the
 * document ID go-to control), on 2026-09-24 to five (recent queries in the query builder box), and the same day to six
 * (Export of the Enterprise query editor). On 2026-09-25 they became seven (the builder of that editor: the button next
 * to save and the dialog it opens). On 2026-09-26 eight (the tab of the read meter, at the end of the Firestore tab
 * bar). On 2026-09-29 nine (Export of Authentication > Users, before Refresh in the action row of the users card). On
 * 2026-09-30 ten (Export of Firestore > Rules, at the end of the action row of the rules card), and the same day eleven
 * (Export of Firestore > Indexes, at the end of the action row of the card with the current table). On 2026-10-12
 * twelve (the import icon to the right of the 'Add document' row of a Panel view collection, the only entry point of
 * the Firestore import). On 2026-10-22 thirteen (the summary card at the top of the 'Query explain' tab of the query
 * builder). On 2026-10-23 they went down to twelve (the fifth, recent queries in the query builder box, was removed
 * together with that feature) and the same day back to thirteen (the quick query button in that place and in the
 * Enterprise editor). On 2026-11-09 fourteen (Export of Firestore > Query insights, to the right of the period picker
 * in the row at the top of the screen). On 2026-12-10 fifteen ('Fields in list' in the header of a Panel view
 * collection, right after the go-to control). On 2026-12-14 fourteen (the Panel view hint popup was removed). On
 * 2026-12-15 fifteen (the chart of query results: the chart button in the result header and the chart area in place of
 * the table, in the query builder and the Enterprise query editor). On 2026-12-16 sixteen (scripts: `Script` at the end
 * of the view switch of the Data tab and the screen of its URL). This array is the contract "leave one out and that UI
 * never appears".
 */
const GATES = () => [
  mocks.checkAndRenderFirestoreApp,
  mocks.checkAndRenderFirestorePanelDoc,
  mocks.checkAndRenderFirestorePanelGoTo,
  mocks.checkAndRenderFirestorePanelListFields,
  mocks.checkAndRenderFirestoreQuickQuery,
  mocks.checkAndRenderFirestorePipelineApp,
  mocks.checkAndRenderFirestoreEditorBuilder,
  mocks.checkAndRenderFirestoreReadMeterTab,
  mocks.checkAndRenderAuthUsersApp,
  mocks.checkAndRenderFirestoreRulesApp,
  mocks.checkAndRenderFirestoreIndexesApp,
  mocks.checkAndRenderFirestorePanelImport,
  mocks.checkAndRenderFirestoreQueryExplain,
  mocks.checkAndRenderFirestoreQueryInsightsApp,
  mocks.checkAndRenderFirestoreChart,
  mocks.checkAndRenderFirestoreJsQuery,
]

const STREAM = 'stream-1'
const DOCUMENTS_ROOT = 'projects/demo/databases/(default)/documents'

/** The cache key is document.name exactly as on the wire (see the header comment of store.ts). */
const key = (path: string) => `${DOCUMENTS_ROOT}/${path}`

// One frame of the Listen channel: the length prefix as a number + a line break + the JSON [[<id>,[<payload>]], ...].
// The same shape as frame() in saveData.chunks.test.ts (test files do not import each other).
function frame(...payloads: unknown[]): string {
  const json = JSON.stringify(payloads.map((payload, index) => [index + 1, [payload]]))

  return `${json.length}\n${json}`
}

function documentChange(path: string, fields: { [key: string]: unknown }) {
  return {
    documentChange: {
      document: {
        createTime: '2024-01-01T00:00:00Z',
        fields,
        name: `${DOCUMENTS_ROOT}/${path}`,
        updateTime: '2024-01-02T00:00:00Z',
      },
      targetIds: [6],
    },
  }
}

const VALID_FRAME = frame(documentChange('users/u1', { name: { stringValue: 'kim' } }))

function chunkMessage(firestoreChunkedText: string) {
  return { firestoreStreamId: STREAM, firestoreChunkedText }
}

// Gets fresh module state (the per-stream buffers of saveData, documentById of the store) for every case. The store is
// the same registry instance that the entry holds.
async function loadIsolated() {
  vi.resetModules()

  const entry = (await import('../entrypoints/app.content/index')).default
  const store = await import('../entrypoints/app.content/firestore/store')

  return { entry, store }
}

/** Only ctx.addEventListener is needed. It records the registrations so that a test can call the callbacks directly. */
function makeCtx() {
  const registrations: Array<{ target: unknown; type: string; callback: (event: any) => unknown }> = []

  const ctx = {
    addEventListener: vi.fn((target: unknown, type: string, callback: (event: any) => unknown) => {
      registrations.push({ target, type, callback })
    }),
  } as any

  return { ctx, registrations }
}

// happy-dom's window.postMessage defers the event to a macrotask. The listener body is synchronous (the call of
// saveFirestoreData), so a few ticks are enough.
async function flushAsync(rounds = 3) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
  }
}

let alertMock: ReturnType<typeof vi.fn>
let windowAddSpy: ReturnType<typeof vi.spyOn>
let documentAddSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  alertMock = vi.fn()
  vi.stubGlobal('alert', alertMock)

  windowAddSpy = vi.spyOn(window, 'addEventListener')
  documentAddSpy = vi.spyOn(document, 'addEventListener')

  // restoreMocks only restores vi.spyOn spies. The shared vi.fn mocks are reset by hand (the pattern of the gate
  // tests).
  mocks.injectScript.mockReset()
  mocks.injectScript.mockResolvedValue({ script: null })
  for (const gate of GATES()) {
    gate.mockReset()
    gate.mockResolvedValue(undefined)
  }
  mocks.noteQueryExplain.mockReset()
})

afterEach(() => {
  // Removes the listeners that main() added. If they stayed, the old module instance would also receive the events of
  // the next case.
  for (const [type, listener] of windowAddSpy.mock.calls as Array<[string, EventListener]>) {
    window.removeEventListener(type, listener)
  }
  for (const [type, listener] of documentAddSpy.mock.calls as Array<[string, EventListener]>) {
    document.removeEventListener(type, listener)
  }

  vi.unstubAllGlobals()
})

describe('script definition', () => {
  it('the default export is the definition object with the matches, the run timing and the way CSS is injected', async () => {
    const { entry } = await loadIsolated()

    expect(entry.matches).toEqual(['https://console.firebase.google.com/*'])
    expect(entry.runAt).toBe('document_start')
    expect(entry.cssInjectionMode).toBe('ui')
    expect(typeof entry.main).toBe('function')
    // Importing has no side effects. The wiring happens only when main() is called.
    expect(mocks.injectScript).not.toHaveBeenCalled()
    for (const gate of GATES()) {
      expect(gate).not.toHaveBeenCalled()
    }
  })
})

describe('window message listener boundary', () => {
  it('the listener survives a null payload that makes saveFirestoreData throw, and the next valid chunk reaches the cache', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, store } = await loadIsolated()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    // A known bug pinned by saveData.chunks.test.ts: when data is null, saveFirestoreData throws a TypeError on
    // accessing data.firestoreChunkedText. This listener has no origin check, so any page can trigger that path with
    // postMessage(null, '*').
    window.postMessage(null, '*')
    await flushAsync()

    // It threw, but the listener boundary caught it, and it is only left in console.log.
    const swallowed = log.mock.calls.map(([firstArg]) => firstArg).find((arg) => arg instanceof TypeError)
    expect(swallowed).toBeInstanceOf(TypeError)
    expect((swallowed as TypeError).message).toMatch(/firestoreChunkedText/)

    // The valid chunk that follows goes through the real saveFirestoreData into the store.
    window.postMessage(chunkMessage(VALID_FRAME), '*')
    await flushAsync()

    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
  })

  it('several malformed payloads in a row do not stop the collection of later chunks', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, store } = await loadIsolated()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    window.postMessage(null, '*')
    window.postMessage('just a string', '*')
    window.postMessage({ someOther: 'shape' }, '*')
    await flushAsync()

    expect(plainCache(store.documentById)).toEqual({})

    window.postMessage(chunkMessage(VALID_FRAME), '*')
    await flushAsync()

    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
  })
})

// **This is a regression test** (2026-09-29). The fifth receiver, saveAuthUsers, is inside its own try: it gets the
// same message even when one of the four before it throws, and a malformed message stops neither it nor the other
// receivers. The receiver is the real one (including the Map in auth/capture.ts that holds the records). The earlier
// receiver is made to throw by dispatching a MessageEvent directly and not by postMessage: postMessage clones the value
// and drops the getter, while dispatchEvent hands that very object to the listener.
describe('window message listener boundary: the Authentication users receiver', () => {
  const PROJECT_ID = 'firexport-test'

  function authMessage(uid: string, extra: { [key: string]: unknown } = {}) {
    return {
      authUsersProject: PROJECT_ID,
      authUsers: [
        { localId: uid, email: `${uid}@example.com`, disabled: false, passwordHash: 'UkVEQUNURUQ=', ...extra },
      ],
    }
  }

  async function loadWithCapture() {
    const loaded = await loadIsolated()
    // The same registry instance that the entry imported (after resetModules in loadIsolated, the entry was the first
    // to import it).
    const capture = await import('../entrypoints/app.content/auth/capture')

    return { ...loaded, capture }
  }

  it('saveAuthUsers receives the same message that made an earlier receiver throw', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, capture } = await loadWithCapture()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    // The field that saveFirestoreData reads first throws. Any other receiver that reads the same field throws as well,
    // and each one is caught by its own try.
    const data = authMessage('u01')
    Object.defineProperty(data, 'firestoreChunkedText', {
      enumerable: true,
      get() {
        throw new Error('receiver boom')
      },
    })

    window.dispatchEvent(new MessageEvent('message', { data }))
    await flushAsync()

    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'receiver boom' }))
    expect(capture.capturedAuthUser(PROJECT_ID, 'u01')).toEqual({
      localId: 'u01',
      email: 'u01@example.com',
      disabled: false,
    })
  })

  it('null, a string, other shapes and wrong auth shapes in a row stop neither saveAuthUsers nor the other receivers', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, store, capture } = await loadWithCapture()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    window.postMessage(null, '*')
    window.postMessage('just a string', '*')
    window.postMessage({ someOther: 'shape' }, '*')
    window.postMessage({ authUsersProject: 1, authUsers: [{ localId: 'x' }] }, '*')
    window.postMessage({ authUsersProject: PROJECT_ID, authUsers: 'not an array' }, '*')
    window.postMessage({ authUsersProject: PROJECT_ID, authUsers: [null, 'u', { localId: '' }] }, '*')
    await flushAsync()

    expect(capture.countCapturedAuthUsers(PROJECT_ID)).toBe(0)
    expect(plainCache(store.documentById)).toEqual({})

    window.postMessage(authMessage('u02'), '*')
    window.postMessage(chunkMessage(VALID_FRAME), '*')
    await flushAsync()

    // A field outside the allowlist (passwordHash) is dropped on the receiving side too.
    expect(capture.capturedAuthUser(PROJECT_ID, 'u02')).toEqual({
      localId: 'u02',
      email: 'u02@example.com',
      disabled: false,
    })
    expect(capture.countCapturedAuthUsers(PROJECT_ID)).toBe(1)
    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
  })

  it('a users message still gets in after a null payload made an earlier receiver throw', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, capture } = await loadWithCapture()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    window.postMessage(null, '*')
    await flushAsync()

    expect(log.mock.calls.some(([firstArg]) => firstArg instanceof TypeError)).toBe(true)

    window.postMessage(authMessage('u03'), '*')
    await flushAsync()

    expect(capture.capturedAuthUser(PROJECT_ID, 'u03')?.localId).toBe('u03')
  })
})

// **This is a regression test** (2026-11-09). The eighth receiver, saveQueryInsights, is inside its own try: it gets
// the same message even when an earlier receiver throws, and a malformed message stops neither it nor the other
// receivers. The receiver is the real one (including the Map in queryInsights/capture.ts).
describe('window message listener boundary: the Firestore query insights receiver', () => {
  const PROJECT_ID = 'firexport-test'

  function insightsMessage(queries: unknown[]) {
    return {
      firestoreInsightsProject: PROJECT_ID,
      firestoreInsightsDatabase: '(default)',
      firestoreInsightsStart: '2026-11-08T08:00:00.000Z',
      firestoreInsightsEnd: '2026-11-09T08:00:00.000Z',
      firestoreInsightsQueries: queries,
    }
  }

  async function loadWithCapture() {
    const loaded = await loadIsolated()
    const capture = await import('../entrypoints/app.content/queryInsights/capture')

    return { ...loaded, capture }
  }

  it('saveQueryInsights receives the same message that made an earlier receiver throw', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, capture } = await loadWithCapture()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    const data = insightsMessage([{ id: '1', text: 'COLLECTION /a', plantedKey: 'PLANTED' }])
    Object.defineProperty(data, 'firestoreChunkedText', {
      enumerable: true,
      get() {
        throw new Error('receiver boom')
      },
    })

    window.dispatchEvent(new MessageEvent('message', { data }))
    await flushAsync()

    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'receiver boom' }))
    expect(capture.capturedQueryInsights(PROJECT_ID, '(default)')?.queries).toEqual([
      { id: '1', text: 'COLLECTION /a' },
    ])
  })

  it('null, a string and wrong shapes in a row stop neither saveQueryInsights nor the other receivers', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, store, capture } = await loadWithCapture()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    window.postMessage(null, '*')
    window.postMessage('just a string', '*')
    window.postMessage({ ...insightsMessage([]), firestoreInsightsProject: 1 }, '*')
    window.postMessage({ ...insightsMessage([]), firestoreInsightsStart: 'yesterday' }, '*')
    window.postMessage({ ...insightsMessage([]), firestoreInsightsQueries: 'not an array' }, '*')
    await flushAsync()

    expect(capture.capturedQueryInsights(PROJECT_ID, '(default)')).toBeNull()

    window.postMessage(insightsMessage([{ id: '1', text: 'A' }, null, { id: 'x' }]), '*')
    window.postMessage(chunkMessage(VALID_FRAME), '*')
    await flushAsync()

    expect(capture.capturedQueryInsights(PROJECT_ID, '(default)')?.queries).toEqual([{ id: '1', text: 'A' }])
    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
  })
})

// **This is a regression test** (2026-09-30). The sixth receiver, saveFirestoreIndexes, is inside its own try: it gets
// the same message even when one of the five before it throws, and a malformed message stops neither it nor the other
// receivers. The receiver is the real one (including the Map in indexes/capture.ts that holds the lists).
describe('window message listener boundary: the Firestore indexes receiver', () => {
  const PROJECT_ID = 'firexport-test'
  const NAME = `projects/${PROJECT_ID}/databases/(default)/collectionGroups/users/indexes/CICAgOjXh4EK`

  function indexesMessage(kind: 'indexes' | 'fields', items: unknown[]) {
    return {
      firestoreIndexesProject: PROJECT_ID,
      firestoreIndexesDatabase: '(default)',
      firestoreIndexesKind: kind,
      firestoreIndexesItems: items,
      firestoreIndexesMore: false,
      firestoreIndexesAppend: false,
    }
  }

  const INDEX = { name: NAME, queryScope: 'COLLECTION', fields: [{ fieldPath: 'status', order: 'ASCENDING' }] }

  async function loadWithCapture() {
    const loaded = await loadIsolated()
    // The same registry instance that the entry imported (after resetModules in loadIsolated, the entry was the first
    // to import it).
    const capture = await import('../entrypoints/app.content/indexes/capture')

    return { ...loaded, capture }
  }

  it('saveFirestoreIndexes receives the same message that made an earlier receiver throw', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, capture } = await loadWithCapture()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    window.postMessage(indexesMessage('fields', []), '*')

    // The field that saveFirestoreData reads first throws, and each receiver is caught by its own try.
    const data = indexesMessage('indexes', [{ ...INDEX, plantedKey: 'PLANTED' }])
    Object.defineProperty(data, 'firestoreChunkedText', {
      enumerable: true,
      get() {
        throw new Error('receiver boom')
      },
    })

    await flushAsync()
    window.dispatchEvent(new MessageEvent('message', { data }))
    await flushAsync()

    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'receiver boom' }))
    expect(capture.capturedFirestoreIndexes(PROJECT_ID, '(default)')).toEqual({ indexes: [INDEX], fields: [] })
  })

  it('null, a string, other shapes and wrong index shapes in a row stop neither saveFirestoreIndexes nor the other receivers', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, store, capture } = await loadWithCapture()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    window.postMessage(null, '*')
    window.postMessage('just a string', '*')
    window.postMessage({ someOther: 'shape' }, '*')
    window.postMessage({ ...indexesMessage('indexes', [INDEX]), firestoreIndexesProject: 1 }, '*')
    window.postMessage({ ...indexesMessage('indexes', [INDEX]), firestoreIndexesDatabase: '-default-' }, '*')
    window.postMessage({ ...indexesMessage('indexes', [INDEX]), firestoreIndexesItems: 'not an array' }, '*')
    window.postMessage({ ...indexesMessage('fields', []), firestoreIndexesMore: 'no' }, '*')
    await flushAsync()

    expect(capture.capturedFirestoreIndexes(PROJECT_ID, '(default)')).toBeNull()
    expect(plainCache(store.documentById)).toEqual({})

    window.postMessage(indexesMessage('indexes', [INDEX, null, { name: 'bad' }]), '*')
    window.postMessage(indexesMessage('fields', []), '*')
    window.postMessage(chunkMessage(VALID_FRAME), '*')
    await flushAsync()

    expect(capture.capturedFirestoreIndexes(PROJECT_ID, '(default)')).toEqual({ indexes: [INDEX], fields: [] })
    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
  })
})

describe('window message listener boundary: the query builder runQuery receiver', () => {
  // **This is a regression test** (2026-10-20). From the 51st document on, the query builder gets its documents only
  // through `:runQuery` (firestore/runQuery.ts). If this receiver stopped along with an exception of an earlier one,
  // the cache would hold only the first 50 again.
  function runQueryMessage(...paths: string[]) {
    return {
      firestoreRunQueryText: JSON.stringify(
        paths.map((path) => ({
          document: {
            name: key(path),
            fields: { name: { stringValue: path } },
            createTime: '2024-01-01T00:00:00Z',
            updateTime: '2024-01-02T00:00:00Z',
          },
          readTime: '2024-01-03T00:00:00Z',
        })),
      ),
    }
  }

  it('saveFirestoreRunQuery receives the same message that made an earlier receiver throw', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, store } = await loadIsolated()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    // The field that saveFirestoreData reads first throws, and each receiver is caught by its own try.
    const data = runQueryMessage('users/u51')
    Object.defineProperty(data, 'firestoreChunkedText', {
      enumerable: true,
      get() {
        throw new Error('receiver boom')
      },
    })

    window.dispatchEvent(new MessageEvent('message', { data }))
    await flushAsync()

    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'receiver boom' }))
    expect(plainCache(store.documentById)).toEqual({ [key('users/u51')]: { name: 'users/u51' } })
  })

  it('Listen chunks and runQuery responses collect in the same cache, and malformed messages in between do not stop it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry, store } = await loadIsolated()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    window.postMessage(null, '*')
    window.postMessage({ firestoreRunQueryText: 42 }, '*')
    window.postMessage({ firestoreRunQueryText: '{not json' }, '*')
    window.postMessage(chunkMessage(VALID_FRAME), '*')
    window.postMessage(runQueryMessage('users/u51', 'users/u52'), '*')
    await flushAsync()

    expect(plainCache(store.documentById)).toEqual({
      [key('users/u1')]: { name: 'kim' },
      [key('users/u51')]: { name: 'users/u51' },
      [key('users/u52')]: { name: 'users/u52' },
    })
  })

  it('query explain gets every element of the response, and the cache is filled even when that side throws (2026-10-22)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    mocks.noteQueryExplain.mockImplementation(() => {
      throw new Error('explain boom')
    })
    const { entry, store } = await loadIsolated()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    const message = runQueryMessage('users/u51')
    window.postMessage(message, '*')
    await flushAsync()

    expect(mocks.noteQueryExplain).toHaveBeenCalledWith(JSON.parse(message.firestoreRunQueryText))
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'explain boom' }))
    expect(plainCache(store.documentById)).toEqual({ [key('users/u51')]: { name: 'users/u51' } })
  })
})

describe('advanced initialization (injectScript)', () => {
  it("success path: calls '/interceptor.js' exactly once with keepInDom: true", async () => {
    const { entry } = await loadIsolated()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    expect(mocks.injectScript).toHaveBeenCalledTimes(1)
    expect(mocks.injectScript).toHaveBeenCalledWith('/interceptor.js', { keepInDom: true })
    expect(alertMock).not.toHaveBeenCalled()
  })

  it("on reject it only shows alert('fail to init firexport'), and main does not throw", async () => {
    const failure = new Error('script load fail')
    mocks.injectScript.mockRejectedValue(failure)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry } = await loadIsolated()
    const { ctx } = makeCtx()

    await expect(entry.main(ctx)).resolves.toBeUndefined()

    expect(alertMock).toHaveBeenCalledTimes(1)
    expect(alertMock).toHaveBeenCalledWith('fail to init firexport')
    expect(log).toHaveBeenCalledWith(failure)
  })

  it('the basic wiring (the message listener) stays alive when the advanced initialization fails', async () => {
    mocks.injectScript.mockRejectedValue(new Error('script load fail'))
    const { entry, store } = await loadIsolated()
    const { ctx } = makeCtx()

    await entry.main(ctx)

    // The message listener was already registered before injectScript. Chunks keep accumulating even though it ended in
    // an alert.
    window.postMessage(chunkMessage(VALID_FRAME), '*')
    await flushAsync()

    expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
  })
})

describe('DOMContentLoaded → delegation to the mount gates', () => {
  it('on the event, passes (null, initUrl, ctx) with the URL of the current location to every gate', async () => {
    const { entry } = await loadIsolated()
    const { ctx } = makeCtx()

    setConsoleUrl({ scopeType: 'collection', scopeName: '/users' })

    await entry.main(ctx)
    // main() only adds the listener and does not call the gates itself.
    for (const gate of GATES()) {
      expect(gate).not.toHaveBeenCalled()
    }

    document.dispatchEvent(new Event('DOMContentLoaded'))
    await flushAsync()

    for (const gate of GATES()) {
      expect(gate).toHaveBeenCalledTimes(1)
      const [oldUrl, newUrl, passedCtx] = gate.mock.calls.at(0) ?? []
      expect(oldUrl).toBeNull()
      expect(newUrl).toBeInstanceOf(URL)
      expect((newUrl as URL).href).toBe(location.href)
      expect(passedCtx).toBe(ctx)
    }
  })
})

describe('wxt:locationchange hookup', () => {
  it('registers one listener through ctx.addEventListener(window, ...)', async () => {
    const { entry } = await loadIsolated()
    const { ctx, registrations } = makeCtx()

    await entry.main(ctx)

    expect(registrations).toHaveLength(1)
    expect(registrations.at(0)?.target).toBe(window)
    expect(registrations.at(0)?.type).toBe('wxt:locationchange')
  })

  it('when the callback gets { oldUrl, newUrl }, delegates to every gate with (oldUrl, newUrl, ctx)', async () => {
    const { entry } = await loadIsolated()
    const { ctx, registrations } = makeCtx()

    await entry.main(ctx)

    const oldUrl = new URL('https://console.firebase.google.com/project/demo/firestore/databases/-default-/data')
    const newUrl = new URL(
      'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/query?view=query-view',
    )

    await registrations.at(0)?.callback({ oldUrl, newUrl })

    for (const gate of GATES()) {
      expect(gate).toHaveBeenCalledTimes(1)
      expect(gate).toHaveBeenCalledWith(oldUrl, newUrl, ctx)
    }
  })
})

// This is a regression test (2026-09-27). The runtime messages that the toolbar popup sends to this tab through the
// background: for now only `readMeterSession`. Other messages are not this listener's business. From 2026-09-24 to
// 10-23 it also received `openQuery`, sent by the popup's recent queries. That was removed together with the feature.
describe('runtime messages', () => {
  // 2026-09-27: the read meter button of the toolbar popup asks for this tab's metering session ID through the
  // background (background/message/readMeter.message.ts). The collected counts are written first and then the answer is
  // sent, so that the page that opens reads the latest numbers.
  it('answers readMeterSession with the session ID of this tab, after writing the collected counts', async () => {
    const { entry } = await loadIsolated()
    const { ctx } = makeCtx()
    const readMeter = await import('../entrypoints/app.content/firestore/readMeter')

    await entry.main(ctx)

    // Counting one read gives it something to write. It has to be written before the answer, without waiting for the
    // debounce (1 second).
    readMeter.noteDocumentList('projects/demo/databases/(default)/documents/users', 3)

    const response = await fakeBrowser.runtime.sendMessage({ type: 'readMeterSession' })
    const session = readMeter.currentReadMeterSessionId()
    const stored = await fakeBrowser.storage.local.get(`readMeter:${session}`)

    expect(response).toEqual({ data: { session } })
    expect(session).toMatch(/^[A-Za-z0-9-]{1,64}$/)
    expect(stored[`readMeter:${session}`]).toMatchObject({ id: session })
  })

  it('does not answer other messages, including the removed openQuery', async () => {
    const { onRuntimeMessage } = await import('../entrypoints/app.content/index')
    const sendResponse = vi.fn()

    expect(onRuntimeMessage({ type: 'track' }, {}, sendResponse)).toBeUndefined()
    expect(
      onRuntimeMessage(
        {
          type: 'openQuery',
          data: { url: 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data' },
        },
        {},
        sendResponse,
      ),
    ).toBeUndefined()
    expect(sendResponse).not.toHaveBeenCalled()
  })
})

// This is a regression test (2026-09-17). One page_view each time the URL is settled: on the first load and on SPA
// navigation, for every page of the console regardless of the mount gates. The background counts the daily limit
// (test/analytics.views.test.ts).
describe('page_view', () => {
  function stubTrack() {
    const tracks: any[] = []

    fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      if (message?.type === 'track') {
        tracks.push(message.data)
      }

      sendResponse({ data: null })
      return true
    })

    return tracks
  }

  it('sends one on DOMContentLoaded and one per wxt:locationchange, and counts pages outside the gates too', async () => {
    const tracks = stubTrack()
    const { entry } = await loadIsolated()
    const { ctx, registrations } = makeCtx()

    await entry.main(ctx)
    expect(tracks).toEqual([])

    document.dispatchEvent(new Event('DOMContentLoaded'))
    await flushAsync()

    const oldUrl = new URL('https://console.firebase.google.com/project/demo/firestore/databases/-default-/data')
    const newUrl = new URL('https://console.firebase.google.com/project/demo/authentication/users')
    await registrations.at(0)?.callback({ oldUrl, newUrl })
    await flushAsync()

    expect(tracks).toEqual([
      { event: 'page_view', props: LANG, accountEmail: null },
      { event: 'page_view', props: LANG, accountEmail: null },
    ])
  })

  it('does not count a URL the console router only passes through on its way to the target: the gates run, and the place it returns to counts (2026-10-27)', async () => {
    // When a quick query draws the same query again (`redrawVia` in consoleRouter.ts), it goes through the same query
    // with only a different limit and comes back. That is not a place the user went to.
    const tracks = stubTrack()
    const { entry } = await loadIsolated()
    const { routeConsole } = await import('../entrypoints/app.content/consoleRouter')
    const { ctx, registrations } = makeCtx()
    const builder = new URL(
      'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers&query=1%7CLIM%7C3%2F100',
    )
    const via = new URL(builder.href.replace('1%7CLIM%7C3%2F100', '1%7CLIM%7C1%2F1'))

    await entry.main(ctx)
    setConsoleUrl({ scopeType: 'collection', scopeName: '/users' })
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'

    const routing = routeConsole(builder.href, { redrawVia: via.href, intervalMs: 5, timeoutMs: 1_000 })

    expect(location.href).toBe(via.href)
    await registrations.at(0)?.callback({ oldUrl: builder, newUrl: via })
    await flushAsync()

    expect(tracks).toEqual([])
    expect(mocks.checkAndRenderFirestoreApp).toHaveBeenCalledTimes(1)

    // The console's router received the URL that is passed through, and rewrites it with its own state.
    history.replaceState({ navigationId: 2 }, '', via.href)
    await vi.waitFor(() => expect(location.href).toBe(builder.href))
    await expect(routing).resolves.toBe('spa')
    await registrations.at(0)?.callback({ oldUrl: via, newUrl: builder })
    await flushAsync()

    expect(tracks).toEqual([{ event: 'page_view', props: LANG, accountEmail: null }])
  })

  it('the mount gates still run when page_view cannot be sent', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { entry } = await loadIsolated()
    const { ctx } = makeCtx()

    await entry.main(ctx)
    document.dispatchEvent(new Event('DOMContentLoaded'))
    await flushAsync()

    expect(mocks.checkAndRenderFirestoreApp).toHaveBeenCalledTimes(1)
    expect(mocks.checkAndRenderFirestorePanelDoc).toHaveBeenCalledTimes(1)
  })
})

// This is a regression test. It is not a characterization test: it asserts the correct behavior.
//
// The regression of 2026-08-27. The new location watcher of wxt 0.21 uses the Navigation API in Chrome, and
// **'navigate' fires before the navigation is committed.** So wxt:locationchange arrived while the DOM was still the
// old page, and checkAndRenderFirestoreApp saw the old host still alive and left through `if (alreadyShadow) return`.
// When the console redrew right after that and destroyed the old host, no trigger was left to mount again: the UI
// disappeared after a single export. The polling watcher of 0.20 fired **after** the URL changed, so it did not have
// this problem. That is not measured, though: it comes from reading the code and the upgrade commit (98332a5). 0.20 was
// not restored and run.
//
// Measured (2026-08-27, in the real console): at 'navigate' location.href was the old URL, and at 'navigatesuccess' it
// was the new URL. That is why patches/wxt@0.21.4.patch switches to navigatesuccess.
//
// This test does not guard our code, it guards **that the patch is alive**. If pnpm install drops the patch or a wxt
// upgrade reverts it, the UI silently dies again, and neither the build nor the types break.
describe('wxt location watcher patch: does not notify before the commit', () => {
  const WATCHER = 'node_modules/wxt/dist/utils/internal/location-watcher.mjs'

  it('the Navigation API branch listens to navigatesuccess', () => {
    const source = readFileSync(join(process.cwd(), WATCHER), 'utf-8')

    expect(source).toContain('"navigatesuccess"')
    expect(source).not.toContain('addEventListener("navigate",')
  })

  it('reads the new URL from the committed location.href and not from event.destination', () => {
    const source = readFileSync(join(process.cwd(), WATCHER), 'utf-8')

    // destination.url is an address that is not committed yet. Reading it would move the event earlier.
    expect(source).not.toContain('event.destination.url')
  })

  it('the polling interval of the fallback without the Navigation API is 1e2 in the installed copy too', () => {
    const source = readFileSync(join(process.cwd(), WATCHER), 'utf-8')

    // The failure this case catches: **only the polling interval** is reverted in node_modules. The case about the
    // patch file itself below reads only patches/, so it would pass that state as green. So would the two cases above,
    // which look only at the Navigation API branch. The literal is pinned because the reverted upstream value is
    // exactly 1e3, and only then does this turn red.
    expect(source).toContain('}, 1e2)')
    expect(source).not.toContain('}, 1e3)')
  })

  it('the patch file itself still has both changes', () => {
    const patch = readFileSync(join(process.cwd(), 'patches/wxt@0.21.4.patch'), 'utf-8')

    expect(patch).toContain('navigatesuccess')
    // Whether the polling interval of the Firefox fallback (1e3 → 1e2), which the patch also carries, was lost when the
    // patch was regenerated. The installed copy is checked separately by the case right above. Either one alone catches
    // only half.
    expect(patch).toContain('1e2')
  })

  it('package.json points to a wxt patch file that is still on disk', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf-8')) as {
      pnpm?: { patchedDependencies?: { [spec: string]: string } }
    }
    const wxtPatch = Object.entries(pkg.pnpm?.patchedDependencies ?? {}).find(([spec]) => spec.startsWith('wxt@'))

    // The failure this case catches: the entry is gone from package.json while node_modules is still the stale one. The
    // three cases above look only at the installed copy and patches/, so they are all green, and the patch silently
    // disappears only at the next clean install.
    expect(wxtPatch).toBeDefined()

    const patchPath = wxtPatch?.at(1) ?? ''

    // A version bump changes the file name, and that is normal, so the name is not pinned. Only the existence of the
    // file it points to is checked: if the path is wrong, pnpm install drops the patch.
    expect(patchPath).toMatch(/^patches\/wxt@.+\.patch$/)
    expect(existsSync(join(process.cwd(), patchPath))).toBe(true)
  })
})
