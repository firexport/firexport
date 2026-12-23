/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { consoleValueProblem, isIdCheckRequest } from '../entrypoints/app.content/firestore/import/console'
import { lastDocumentPath, runConsoleImport } from '../entrypoints/app.content/firestore/import/consoleRun'
import type { ConsoleRunOptions } from '../entrypoints/app.content/firestore/import/consoleRun'
import type { RestValue } from '../entrypoints/app.content/firestore/import/fields'
import type { PlannedWrite } from '../entrypoints/app.content/firestore/import/plan'
import { mountFakeAddDocument } from './helpers/fakeAddDocument'
import type { FakeAddDocument } from './helpers/fakeAddDocument'

// The specification of new behavior (2026-10-23). The route that imports without a Google account: it presses the
// console's "Add document" dialog instead (firestore/import/console.ts, consoleRun.ts). The fake dialog
// (test/helpers/fakeAddDocument.ts) has the DOM and the order measured that day. What this pins: the values go into the
// console's fields unchanged and are written; **save is not pressed before the ID check has finished** (the console's
// save is a `PATCH` without a precondition, so pressing it in between would overwrite); an ID that already exists is a
// failure of that row, and it goes on to the next; when the console cannot create, when the outcome is unknown, or when
// nothing can be pressed, it stops and leaves everything from that document on; values that the console cannot enter
// exactly are known in advance.
//
// What cannot be seen here: the Angular validation and timing of the real console, and whether the real resource timing
// (`PerformanceObserver`) shows that `:commit` to the content script.

const COLLECTION = 'users'
const PREFIX = 'projects/demo/databases/(default)'

afterEach(() => {
  document.body.innerHTML = ''
  document.head.innerHTML = ''
})

function write(row: number, id: string, fields: { [name: string]: RestValue }): PlannedWrite {
  return {
    row,
    id,
    write: { update: { name: `${PREFIX}/documents/${COLLECTION}/${id}`, fields }, currentDocument: { exists: false } },
  }
}

/**
 * A run. Waiting takes short real time (the delays of the fake dialog are real setTimeouts), and the limits are reached
 * early through `now`.
 */
function run(fake: FakeAddDocument, writes: PlannedWrite[], options: Partial<ConsoleRunOptions> = {}) {
  const progress: Array<{ written: number; failed: number }> = []
  const result = runConsoleImport(writes, {
    collectionPath: COLLECTION,
    databasePrefix: PREFIX,
    findCollectionPanel: () => fake.panel,
    readHref: fake.href,
    watchIdCheck: fake.watch,
    signal: new AbortController().signal,
    onProgress: (p) => progress.push(p),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 3))),
    ...options,
  })

  return { result, progress }
}

/** A clock that moves by this much on every call: it passes the limits (15 seconds, 20 seconds) in a few calls. */
function jumpingClock(step: number) {
  let now = 0

  return () => {
    now += step
    return now
  }
}

describe('creates through the console\'s "Add document"', () => {
  it('the values go into the console fields unchanged and are written: every type, down into maps and arrays', async () => {
    const fake = mountFakeAddDocument(COLLECTION)
    const fields: { [name: string]: RestValue } = {
      name: { stringValue: 'Kim' },
      age: { integerValue: '9007199254740993' },
      ratio: { doubleValue: 1.5 },
      ok: { booleanValue: true },
      nothing: { nullValue: null },
      joined: { timestampValue: '2026-08-24T04:16:09Z' },
      loc: { geoPointValue: { latitude: 37.5, longitude: 127 } },
      ref: { referenceValue: `${PREFIX}/documents/fx_basic/b2` },
      m: { mapValue: { fields: { k: { stringValue: 'v' } } } },
      arr: { arrayValue: { values: [{ stringValue: 'a' }, { integerValue: '2' }] } },
    }
    const { result, progress } = run(fake, [write(1, 'u1', fields), write(2, 'u2', { name: { stringValue: 'Lee' } })])
    const outcome = await result

    expect(outcome).toEqual({ state: 'done', written: 2, failures: [], remaining: [], error: null })
    expect(progress).toEqual([
      { written: 1, failed: 0 },
      { written: 2, failed: 0 },
    ])
    expect(fake.documents.get('u1')).toEqual({
      name: { stringValue: 'Kim' },
      age: { integerValue: '9007199254740993' },
      ratio: { doubleValue: 1.5 },
      ok: { booleanValue: true },
      nothing: { nullValue: null },
      joined: { timestampValue: '2026-08-24T04:16:09.000Z' },
      loc: { geoPointValue: { latitude: 37.5, longitude: 127 } },
      ref: { referenceValue: `${PREFIX}/documents/fx_basic/b2` },
      m: { mapValue: { fields: { k: { stringValue: 'v' } } } },
      arr: { arrayValue: { values: [{ stringValue: 'a' }, { integerValue: '2' }] } },
    })
    expect(fake.documents.get('u2')).toEqual({ name: { stringValue: 'Lee' } })
    expect(fake.overwrites).toEqual([])
    // All dialogs are closed, and the style that hides them during the run is gone too.
    expect(document.querySelector('mat-dialog-container')).toBeNull()
    expect(document.getElementById('firexport-doc-edit-hide')).toBeNull()
  })

  it('does not press save before the ID check has finished: an existing ID is a failure of that row, is not overwritten, and it goes on to the next', async () => {
    const fake = mountFakeAddDocument(COLLECTION, { existing: ['u1'], delayMs: 20 })
    const outcome = await run(fake, [
      write(1, 'u1', { a: { stringValue: 'x' } }),
      write(2, 'u2', { a: { stringValue: 'y' } }),
    ]).result

    expect(outcome.state).toBe('done')
    expect(outcome.written).toBe(1)
    expect(outcome.failures).toEqual([
      { row: 1, id: 'u1', code: 'ALREADY_EXISTS', message: '이미 이 컬렉션의 다른 문서에서 사용하는 ID입니다.' },
    ])
    expect(fake.overwrites).toEqual([])
    expect(fake.documents.get('u1')).toEqual({})
    expect(fake.documents.get('u2')).toEqual({ a: { stringValue: 'y' } })
  })

  // regression (2026-10-23, in the real console): a canceled dialog stays as `mat-dialog-container` while it closes.
  // When opening the very next document (the one after an existing ID), it was taken for a dialog the user had opened,
  // and the run stopped with `CONSOLE_BUSY`. Now it waits for it to go away.
  it('waits while the dialog canceled for an existing ID closes, and then opens the next document', async () => {
    const fake = mountFakeAddDocument(COLLECTION, { existing: ['u1'], delayMs: 30 })
    const writes = [write(1, 'u1', { a: { stringValue: 'x' } }), write(2, 'u2', { a: { stringValue: 'y' } })]

    expect(await run(fake, writes).result).toMatchObject({ state: 'done', written: 1, error: null })
    expect(fake.documents.get('u2')).toEqual({ a: { stringValue: 'y' } })
  })

  it('when it cannot see the ID check, stops without pressing: it closes the dialog with cancel and leaves everything from that document on', async () => {
    const fake = mountFakeAddDocument(COLLECTION)
    fake.skipChecks()
    const writes = [write(1, 'u1', { a: { stringValue: 'x' } })]
    const outcome = await run(fake, writes, { now: jumpingClock(5_000) }).result

    expect(outcome).toMatchObject({
      state: 'stopped',
      written: 0,
      remaining: writes,
      error: { code: 'CONSOLE_ID_CHECK' },
    })
    expect(fake.documents.size).toBe(0)
    // The canceled dialog stays for a moment while it closes (as in the console), and then goes away.
    await vi.waitFor(() => expect(document.querySelector('mat-dialog-container')).toBeNull())
  })

  it('when the console cannot create it (snackbar), stops and leaves everything from that document on: the ones before it are written', async () => {
    const fake = mountFakeAddDocument(COLLECTION)
    const writes = [write(1, 'u1', { a: { stringValue: 'x' } }), write(2, 'u2', { a: { stringValue: 'y' } })]
    fake.failFor('u2', '문서를 만드는 중에 오류가 발생했습니다.')

    expect(await run(fake, writes).result).toEqual({
      state: 'stopped',
      written: 1,
      failures: [],
      remaining: [writes[1]],
      error: { code: 'CONSOLE_WRITE_FAILED', detail: '문서를 만드는 중에 오류가 발생했습니다.' },
    })
  })

  it('when the new document does not open in time, stops as unknown: leaves everything from that document on (on a retry the ID check prevents writing it twice)', async () => {
    const fake = mountFakeAddDocument(COLLECTION)
    const writes = [write(1, 'u1', { a: { stringValue: 'x' } })]
    let calls = 0
    // Real time up to the check, and after the save the clock takes large steps.
    const now = () => {
      calls += 1
      return calls < 40 ? 0 : calls * 10_000
    }
    fake.hang()

    expect(await run(fake, writes, { now }).result).toMatchObject({
      state: 'stopped',
      written: 0,
      remaining: writes,
      error: { code: 'CONSOLE_TIMEOUT' },
    })
  })

  it('does not press when the parent path of the dialog is not the collection to write to', async () => {
    const fake = mountFakeAddDocument(COLLECTION)
    fake.setDialogPath('/orders')
    const writes = [write(1, 'u1', { a: { stringValue: 'x' } })]

    expect(await run(fake, writes).result).toMatchObject({
      state: 'stopped',
      remaining: writes,
      error: { code: 'CONSOLE_DRIVER', detail: 'wrong_path path' },
    })
    // The canceled dialog stays for a moment while it closes (as in the console), and then goes away.
    await vi.waitFor(() => expect(document.querySelector('mat-dialog-container')).toBeNull())
    expect(fake.documents.size).toBe(0)
  })

  it('presses nothing when the panel is gone or a console dialog opened by the user is there', async () => {
    const fake = mountFakeAddDocument(COLLECTION)
    const writes = [write(1, 'u1', { a: { stringValue: 'x' } })]

    expect(await run(fake, writes, { findCollectionPanel: () => null }).result).toMatchObject({
      state: 'stopped',
      error: { code: 'CONSOLE_NO_PANEL' },
    })

    document.body.append(document.createElement('mat-dialog-container'))

    expect(await run(fake, writes).result).toMatchObject({ state: 'stopped', error: { code: 'CONSOLE_BUSY' } })
    expect(fake.documents.size).toBe(0)
  })

  it('stopping takes effect between documents', async () => {
    const fake = mountFakeAddDocument(COLLECTION)
    const controller = new AbortController()
    const writes = [write(1, 'u1', { a: { stringValue: 'x' } }), write(2, 'u2', { a: { stringValue: 'y' } })]
    const pending = run(fake, writes, {
      signal: controller.signal,
      onProgress: () => {
        controller.abort()
      },
    })

    expect(await pending.result).toMatchObject({ state: 'cancelled', written: 1, remaining: [writes[1]] })
  })
})

describe('values the console cannot enter exactly', () => {
  it.each([
    ['bytes', { b: { bytesValue: 'AAE=' } }, { field: 'b', reason: 'bytes' }],
    ['milliseconds', { t: { timestampValue: '2026-01-01T00:00:00.123Z' } }, { field: 't', reason: 'precision' }],
    ['microseconds', { t: { timestampValue: '2026-01-01T00:00:00.000001Z' } }, { field: 't', reason: 'precision' }],
    ['NaN', { d: { doubleValue: 'NaN' } }, { field: 'd', reason: 'number' }],
    ['-0', { d: { doubleValue: -0 } }, { field: 'd', reason: 'number' }],
    ['inside a map', { m: { mapValue: { fields: { b: { bytesValue: 'AAE=' } } } } }, { field: 'm', reason: 'bytes' }],
    [
      'inside an array',
      { a: { arrayValue: { values: [{ doubleValue: 'Infinity' }] } } },
      { field: 'a', reason: 'number' },
    ],
  ] as const)('%s', (_label, fields, expected) => {
    expect(consoleValueProblem(fields as { [name: string]: RestValue })).toEqual(expected)
  })

  it('the rest can be entered, even fractional seconds that end in 0', () => {
    expect(
      consoleValueProblem({
        s: { stringValue: 'x' },
        i: { integerValue: '1' },
        d: { doubleValue: 1e21 },
        t: { timestampValue: '2026-01-01T00:00:00.000000Z' },
        n: { nullValue: null },
        m: { mapValue: {} },
        a: { arrayValue: {} },
      }),
    ).toBeNull()
  })
})

describe('signals from the console', () => {
  it('the ID check is the documents:commit of that database', () => {
    expect(
      isIdCheckRequest(
        'https://firestore.clients6.google.com/v1/projects/demo/databases/(default)/documents:commit?key=x',
      ),
    ).toBe(true)
    expect(
      isIdCheckRequest(
        'https://firestore.clients6.google.com/v1/projects/demo/databases/(default)/documents:batchGet?key=x',
      ),
    ).toBe(false)
    expect(isIdCheckRequest('not a url')).toBe(false)
  })

  it('the deepest document opened by the console URL', () => {
    const base = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'

    expect(lastDocumentPath(`${base}/~2Fusers~2Fu1`)).toBe('users/u1')
    expect(lastDocumentPath(`${base}/~2Fa~2Fb~2Fc~2Fd`)).toBe('a/b/c/d')
    expect(lastDocumentPath(`${base}/~2Fusers`)).toBeNull()
    expect(lastDocumentPath('not a url')).toBeNull()
  })
})
