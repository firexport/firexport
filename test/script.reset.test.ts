import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// **This is a regression test.** Changing the active project resets the structure saved by scans and the last code
// (2026-12-16; utils/scriptStorage.ts, background/google/projectSwitch.ts, app.content/firestore/jsQuery/reset.ts). It
// protects:
//  - Clearing removes only the script keys, that is, the last code (`scriptCode`) and the structure (the
//    `scriptSchema:` prefix, `scriptSchemaIndex`), and records the time in `scriptResetAt`.
//  - An open tab hears that notification and drops what it has in memory. A write of that tab that crossed with the
//    clearing (it read, the clearing ran, then it wrote) does not remain either.
//  - Edits after the notification stay. Code that was read ahead is dropped, and a read in progress does not leave the
//    earlier code behind either.
// A reset during a scan is in schema.scan.test.ts, the screen being shown again in jsQuery.screen.render.test.tsx, and
// the whole change of the active project in google.message.test.ts.

type Modules = {
  storage: typeof import('../utils/scriptStorage')
  reset: typeof import('../entrypoints/app.content/firestore/jsQuery/reset')
  code: typeof import('../entrypoints/app.content/firestore/jsQuery/codeStore')
  screen: typeof import('../entrypoints/app.content/firestore/jsQuery/screenState')
  schema: typeof import('../entrypoints/app.content/firestore/schema/store')
}

const DB = 'projects/demo/databases/(default)'
const CODE_KEY = 'demo/(default)'

let m: Modules

beforeEach(async () => {
  vi.resetModules()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  m = {
    storage: await import('../utils/scriptStorage'),
    reset: await import('../entrypoints/app.content/firestore/jsQuery/reset'),
    code: await import('../entrypoints/app.content/firestore/jsQuery/codeStore'),
    screen: await import('../entrypoints/app.content/firestore/jsQuery/screenState'),
    schema: await import('../entrypoints/app.content/firestore/schema/store'),
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function doc(path: string, fields: object) {
  return { name: `${DB}/documents/${path}`, fields }
}

async function scriptKeys(): Promise<string[]> {
  return Object.keys(await fakeBrowser.storage.local.get(null))
    .filter((key) => key.startsWith('script'))
    .sort()
}

/** Until the notification reaches the tab and that tab's write is finished. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  await m.code.flushJsQueryCode()
  await m.schema.flushSchema()
}

describe('clearScriptStorage — background', () => {
  it('removes only the script keys and records the time, which reaches the listening tab', async () => {
    await fakeBrowser.storage.local.set({
      scriptCode: { [CODE_KEY]: { code: 'return 1', at: 1 } },
      [`scriptSchema:${DB}`]: { v: 1, u: 1, c: {} },
      scriptSchemaIndex: { [DB]: [1, 10] },
      quickQueries: [],
    })

    const heard = vi.fn()

    m.storage.subscribeScriptReset(heard)
    await m.storage.clearScriptStorage(1234)

    expect(await scriptKeys()).toEqual(['scriptResetAt'])
    expect((await fakeBrowser.storage.local.get('scriptResetAt')).scriptResetAt).toBe(1234)
    expect((await fakeBrowser.storage.local.get('quickQueries')).quickQueries).toEqual([])
    expect(heard).toHaveBeenCalledTimes(1)
  })
})

describe('an open tab hears the notification and drops its memory', () => {
  it('does not write the collected structure or the code edits', async () => {
    m.reset.startScriptReset()
    m.schema.noteSchemaDocuments([doc('users/u1', { name: { stringValue: 'x' } })])
    m.code.saveJsQueryCode(CODE_KEY, 'return 1')

    await m.storage.clearScriptStorage()
    await settle()

    expect(await scriptKeys()).toEqual(['scriptResetAt'])
    expect((await m.schema.loadSchema(DB)).c).toEqual({})
    expect(await m.code.loadJsQueryCode(CODE_KEY)).toBeNull()
  })

  it('a write of this tab that crossed with the clearing does not remain either', async () => {
    m.reset.startScriptReset()
    m.schema.noteSchemaDocuments([doc('users/u1', { name: { stringValue: 'x' } })])
    m.code.saveJsQueryCode(CODE_KEY, 'return 1')

    // After this tab's write has read what is stored, the background clears it, and then this tab's write lands (in
    // Chrome the processes are different, which opens this gap).
    const set = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local)
    let release: () => void = () => {}
    const parked = new Promise<void>((resolve) => {
      release = resolve
    })

    vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items: { [key: string]: any }) => {
      if (Object.keys(items).some((key) => key.startsWith('scriptSchema') || key === 'scriptCode')) {
        await parked
      }

      return set(items)
    })

    const writes = Promise.all([m.schema.flushSchema(), m.code.flushJsQueryCode()])

    await new Promise((resolve) => setTimeout(resolve, 0))
    await m.storage.clearScriptStorage()
    release()
    await writes
    await settle()

    expect(await scriptKeys()).toEqual(['scriptResetAt'])
  })

  it('edits after the notification stay', async () => {
    m.reset.startScriptReset()
    await m.storage.clearScriptStorage()
    await settle()

    m.code.saveJsQueryCode(CODE_KEY, 'return 2')
    m.schema.noteSchemaDocuments([doc('logs/l1', { level: { stringValue: 'x' } })])
    await settle()

    expect(await m.code.loadJsQueryCode(CODE_KEY)).toBe('return 2')
    expect(Object.keys((await fakeBrowser.storage.local.get(`scriptSchema:${DB}`))[`scriptSchema:${DB}`].c)).toEqual([
      'logs',
    ])
  })

  it('drops code that was read ahead and tells the screen, and a read in progress does not leave the earlier code behind either', async () => {
    await fakeBrowser.storage.local.set({
      scriptCode: { [CODE_KEY]: { code: 'return 1', at: 1 }, 'demo/b': { code: 'b', at: 1 } },
    })
    m.reset.startScriptReset()

    await m.screen.preloadJsQueryCode(CODE_KEY)
    expect(m.screen.preloadedJsQueryCode(CODE_KEY)).toBe('return 1')

    const loading = m.screen.preloadJsQueryCode('demo/b')
    const heard = vi.fn()

    m.screen.subscribeJsQueryCodeReset(heard)
    m.reset.resetScriptMemory()

    expect(await loading).toBeNull()
    expect(m.screen.preloadedJsQueryCode(CODE_KEY)).toBeUndefined()
    expect(m.screen.preloadedJsQueryCode('demo/b')).toBeUndefined()
    expect(m.screen.readJsQueryCodeReset()).toBe(1)
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
