/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  DATABASE_LEVEL,
  READ_METER_BYTE_BUDGET,
  READ_METER_COARSE_MS,
  READ_METER_COLLECTION_LIMIT,
  READ_METER_COLLECTION_PATH_LIMIT,
  READ_METER_DATABASE_LIMIT,
  READ_METER_RETENTION_MS,
  READ_METER_SESSION_BYTE_LIMIT,
  READ_METER_SESSION_LIMIT,
  READ_METER_TIMELINE_LIMIT,
  READ_METER_TRIMMED_KEY,
  isReadMeterKey,
  minuteOf,
  readMeterKey,
  toReadMeterSession,
} from '../utils/readMeter'
import type { ReadMeterSession } from '../utils/readMeter'
import type { ProjectAccess } from '../utils/googleProject'

// **This is a regression test.** The counting side of the read meter (entrypoints/app.content/firestore/readMeter.ts,
// 2026-09-26). It does not freeze the current behavior; it asserts that the counting matches what was measured that day
// and the official billing rules.
//
// Measured 2026-09-26 (`firexport-test`, Chrome 153, Korean console): opening `fx_types` (23 documents) in the Panel
// view brought one document ID list (23) and 30 documentChanges over four Listen targets: 1010 (5) and 1012 (1), which
// were REMOVEd, and 1014 (23) and 1016 (the 1 automatically selected document). Cloud Monitoring's `read_ops_count` for
// that minute was 53 = 23 + 30. In the same minute one `:listCollectionIds` also went out for the automatically opened
// document (`t01_string`), but the dashboard counted it as 0 (it counts per returned ID, and there were no
// subcollections). Here it counts as 1 by the billing rules, so the total is **54**. That 1 is where the meter and the
// dashboard differ on purpose. The first describe below rebuilds that sequence with synthetic frames (the original
// frames were not captured; only the target numbers and document counts are from that day). The real captures
// (test/fixtures/listen-channel/) are also run through the whole of saveData.
//
// A document that left the result because it changed (`removedTargetIds` of a documentChange) is 1, and a deleted
// document (`documentDelete`) is 0. Measured 2026-12-11 (test/fixtures/listen-channel/leave.json): changing 50
// documents out of a result held by a console filter and then deleting 50 gave a `read_ops_count` of 50 and 0.
//
// Choices that were not measured are pinned here too: a documentChange on several targets counts once per target (never
// seen), and `documentRemove` is 0 (never received from the console, and the response does not say whether the document
// changed or was deleted). If they change, this test says so.
//
// What this does not prove: whether the count matches the bill (the bill cannot tell the console's reads from the
// app's), and whether the browser waits for the write in `pagehide` to finish.

const PROJECT_ROOT = 'projects/firexport-test/databases'
const DB = `${PROJECT_ROOT}/(default)`
const ROOT = `${DB}/documents`
const OTHER_DB = `${PROJECT_ROOT}/named-db`
const T0 = Date.parse('2026-09-26T03:00:00Z')

type Meter = Awaited<ReturnType<typeof load>>

/**
 * In the happy-dom environment import.meta.url is not a file path (the same trap as in export.pipeline.test.ts), so the
 * file is looked up from the working directory.
 */
function fixtureText(path: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/${path}`), 'utf8')
}

/**
 * Loads the meter and the three modules that call it as new modules, because the session state lives at the top level
 * of the module (the same reason as feed in saveData.realCapture.test.ts).
 */
async function load() {
  vi.resetModules()

  const meter = await import('../entrypoints/app.content/firestore/readMeter')
  const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')
  const { saveFirestoreDocumentList } = await import('../entrypoints/app.content/firestore/documentList')
  const { readPipelineReadUnits, saveFirestorePipelineRun } = await import(
    '../entrypoints/app.content/firestore/pipeline'
  )
  const { saveFirestoreRunQuery } = await import('../entrypoints/app.content/firestore/runQuery')
  const { readOperationsOf } = await import('../entrypoints/app.content/firestore/aggregationReads')

  return {
    ...meter,
    saveFirestoreData,
    saveFirestoreDocumentList,
    readPipelineReadUnits,
    saveFirestorePipelineRun,
    readOperationsOf,
    saveFirestoreRunQuery,
  }
}

/** Writes now (flush) and reads the stored value of this session. null if there is none. */
async function stored(meter: Meter): Promise<ReadMeterSession | null> {
  await meter.flushReadMeter()

  const key = readMeterKey(meter.currentReadMeterSessionId())
  const value = (await fakeBrowser.storage.local.get(key))[key]

  return value === undefined ? null : toReadMeterSession(value)
}

let seq = 0

function tuple(payload: unknown): unknown[] {
  seq += 1
  return [seq, [payload]]
}

function targetChange(targetChangeType: string, ...targetIds: number[]) {
  return tuple({ targetChange: { targetChangeType, targetIds, resumeToken: 'CgkI', readTime: '2026-09-26T03:00:00Z' } })
}

function documentChange(path: string, ...targetIds: number[]) {
  return tuple({
    documentChange: {
      document: {
        name: `${ROOT}/${path}`,
        fields: { v: { stringValue: 'x' } },
        createTime: '2026-09-26T03:00:00Z',
        updateTime: '2026-09-26T03:00:00Z',
      },
      targetIds,
    },
  })
}

/**
 * A document that left the result because it changed. It carries the new value; the targets it left are in
 * `removedTargetIds`, and the targets it still matches are in `targetIds` (DocumentChange in the proto).
 */
function documentLeft(path: string, removedTargetIds: number[], targetIds: number[] = []) {
  return tuple({
    documentChange: {
      document: {
        name: `${ROOT}/${path}`,
        fields: { v: { stringValue: 'y' } },
        createTime: '2026-09-26T03:00:00Z',
        updateTime: '2026-09-26T03:01:00Z',
      },
      ...(targetIds.length > 0 ? { targetIds } : {}),
      removedTargetIds,
    },
  })
}

/**
 * A deleted document (`documentDelete`) or a document that left the view (`documentRemove`). Both carry only the name.
 */
function documentGone(kind: 'documentDelete' | 'documentRemove', path: string, ...removedTargetIds: number[]) {
  return tuple({ [kind]: { document: `${ROOT}/${path}`, removedTargetIds, readTime: '2026-09-26T03:01:00Z' } })
}

function docs(collection: string, count: number, ...targetIds: number[]) {
  const tuples: unknown[] = []

  for (let i = 1; i <= count; i += 1) {
    tuples.push(documentChange(`${collection}/d${String(i).padStart(2, '0')}`, ...targetIds))
  }

  return tuples
}

function listenReads(session: ReadMeterSession | null, database = DB): number {
  let total = 0

  for (const bySource of Object.values(session?.counts[database] ?? {})) {
    total += bySource.listen ?? 0
  }

  return total
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('Listen: one documentChange is 1 read per target', () => {
  it('reproduces the fx_types measurement: ID list 23 + documentChange 30 = 53 (same as the dashboard) + subcollection check 1 = 54', async () => {
    const meter = await load()

    meter.noteListenFrames(
      [
        [targetChange('ADD', 1010), ...docs('fx_types', 5, 1010), targetChange('CURRENT', 1010)],
        [targetChange('ADD', 1012), documentChange('fx_types/t01_string', 1012), targetChange('CURRENT', 1012)],
        [targetChange('REMOVE', 1010), targetChange('REMOVE', 1012)],
        [targetChange('ADD', 1014), ...docs('fx_types', 23, 1014), targetChange('CURRENT', 1014)],
        [targetChange('ADD', 1016), documentChange('fx_types/t01_string', 1016), targetChange('CURRENT', 1016)],
      ],
      DB,
    )
    meter.noteDocumentList(`${ROOT}/fx_types`, 23)

    // Up to here it is the dashboard's 53.
    expect((await stored(meter))?.timeline).toEqual({ [DB]: [[minuteOf(T0), 53, 0, 0, 0]] })

    // The subcollection check of the automatically opened document `t01_string`
    // (`…/documents/fx_types/t01_string:listCollectionIds`). The dashboard says 0; here it is 1 by the billing rules.
    // They differ on purpose (`collection_list` in utils/readMeter.ts).
    meter.saveReadMeterRead(
      { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: DB, firestoreMeterCollection: 'fx_types' },
      null as any,
    )

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { fx_types: { listen: 30, document_list: 23, collection_list: 1 } } })
    expect(session?.watching).toEqual({ [DB]: 2 })
    expect(session?.liveUpdates).toEqual({})
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 54, 0, 0, 0]] })
    expect(session?.lastDatabase).toBe(DB)
  })

  it('a query that becomes CURRENT without documents is the minimum of 1, and goes to the database level because the collection is unknown', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), targetChange('CURRENT', 2)]], DB)

    expect((await stored(meter))?.counts).toEqual({ [DB]: { [DATABASE_LEVEL]: { listen: 1 } } })
  })

  it('counts it once even if CURRENT comes again for the same target', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), targetChange('CURRENT', 2), targetChange('CURRENT', 2)]], DB)

    expect(listenReads(await stored(meter))).toBe(1)
  })

  it('a documentChange after CURRENT is a change made while watching (liveUpdates)', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 3, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[documentChange('users/d01', 2)], [documentChange('users/d04', 2)]], DB)

    const session = await stored(meter)

    expect(session?.counts[DB]?.users).toEqual({ listen: 5 })
    expect(session?.liveUpdates).toEqual({ [DB]: 2 })
  })

  // Measured 2026-09-26: target 1002 of the query builder went ADD → 60 → CURRENT → RESET → the same 60 → CURRENT, and
  // read_ops_count charged only 60 (header comment of readMeter.ts, "RESET is not billed").
  it('does not count the documents that come again between RESET and CURRENT; they are not changes made while watching either', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 3, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[targetChange('RESET', 2), ...docs('users', 3, 2), targetChange('CURRENT', 2)]], DB)

    const session = await stored(meter)

    expect(listenReads(session)).toBe(3)
    expect(session?.liveUpdates).toEqual({})
  })

  it('a CURRENT after RESET does not charge the minimum of 1 for a query without results', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[targetChange('RESET', 2), targetChange('CURRENT', 2)]], DB)

    expect(listenReads(await stored(meter))).toBe(1)
  })

  it('counts the next change of a target that became CURRENT again after RESET (a change made while watching)', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 3, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[targetChange('RESET', 2), ...docs('users', 3, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[documentChange('users/d01', 2)]], DB)

    const session = await stored(meter)

    expect(listenReads(session)).toBe(4)
    expect(session?.liveUpdates).toEqual({ [DB]: 1 })
  })

  it('REMOVE takes the target out of the watching count', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), targetChange('ADD', 4), ...docs('users', 1, 2)]], DB)
    expect((await stored(meter))?.watching).toEqual({ [DB]: 2 })

    meter.noteListenFrames([[targetChange('REMOVE', 2)]], DB)
    expect((await stored(meter))?.watching).toEqual({ [DB]: 1 })

    meter.noteListenFrames([[targetChange('REMOVE', 4)]], DB)
    expect((await stored(meter))?.watching).toEqual({ [DB]: 0 })
  })

  // Measured 2026-10-20 (run-query/bigcoll.json): the query builder sends the same addTarget twice, and the server
  // rejects the second one with a REMOVE that carries a `cause` of code 6. The target keeps running: documents and
  // CURRENT arrive with the same ID afterwards. The target used to be forgotten on that REMOVE, so for a query without
  // results CURRENT could not find the target, and both the minimum of 1 and `watching` were lost.
  it("does not close the target when the cause of the REMOVE is ALREADY_EXISTS ('Target ID already exists'): a query without results keeps its minimum of 1 and its watching count", async () => {
    const meter = await load()
    const duplicate = tuple({
      targetChange: {
        targetChangeType: 'REMOVE',
        targetIds: [1002],
        cause: { code: 6, message: 'Target ID already exists: 1002' },
      },
    })

    meter.noteListenFrames([[targetChange('ADD', 1002), duplicate, targetChange('CURRENT', 1002)]], DB)

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { [DATABASE_LEVEL]: { listen: 1 } } })
    expect(session?.watching).toEqual({ [DB]: 1 })
  })

  it('a REMOVE with another cause closes the target', async () => {
    const meter = await load()
    const denied = tuple({
      targetChange: {
        targetChangeType: 'REMOVE',
        targetIds: [2],
        cause: { code: 7, message: 'Missing or insufficient permissions.' },
      },
    })

    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 1, 2)]], DB)
    expect((await stored(meter))?.watching).toEqual({ [DB]: 1 })

    meter.noteListenFrames([[denied]], DB)
    expect((await stored(meter))?.watching).toEqual({ [DB]: 0 })
  })

  it('deleted documents, documentRemove, existence filters, noop and a global NO_CHANGE are 0, and nothing is written when nothing was counted', async () => {
    const meter = await load()

    meter.noteListenFrames(
      [
        [
          [1, ['noop']],
          documentGone('documentDelete', 'users/u1', 2),
          documentGone('documentRemove', 'users/u1', 2),
          tuple({ filter: { targetId: 2, count: 3 } }),
          tuple({ targetChange: { resumeToken: 'CgkI', readTime: '2026-09-26T03:00:00Z' } }),
          tuple({ documentChange: { document: { name: `${ROOT}/users/u1` }, targetIds: [], removedTargetIds: [] } }),
        ],
      ],
      DB,
    )

    expect(await stored(meter)).toBeNull()
  })

  // Billing documentation "Listening to query results": a document that leaves the result because it changed is also 1,
  // and a deleted document is 0. Every document that left used to be counted as 0 (fixed 2026-12-11; header comment of
  // readMeter.ts, "Documents missing from the result").
  it('a document that left the result because it changed (removedTargetIds of a documentChange) is 1, and also in liveUpdates while watching. A deleted document is 0', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 3, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[documentLeft('users/d01', [2])], [documentGone('documentDelete', 'users/d02', 2)]], DB)

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { users: { listen: 4 } } })
    expect(session?.liveUpdates).toEqual({ [DB]: 1 })
    // The target keeps running after a document leaves.
    expect(session?.watching).toEqual({ [DB]: 1 })
  })

  it('counts a document that left before CURRENT too, but not in liveUpdates, because it is still part of the first result', async () => {
    const meter = await load()

    meter.noteListenFrames(
      [[targetChange('ADD', 2), ...docs('users', 2, 2), documentLeft('users/d01', [2]), targetChange('CURRENT', 2)]],
      DB,
    )

    const session = await stored(meter)

    expect(listenReads(session)).toBe(3)
    expect(session?.liveUpdates).toEqual({})
  })

  it('does not count a document that left while resyncing (after RESET, before CURRENT)', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 3, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames(
      [[targetChange('RESET', 2), ...docs('users', 2, 2), documentLeft('users/d03', [2]), targetChange('CURRENT', 2)]],
      DB,
    )

    const session = await stored(meter)

    expect(listenReads(session)).toBe(3)
    expect(session?.liveUpdates).toEqual({})
  })

  it('[choice not measured] a documentChange that leaves one target and enters another counts once per target', async () => {
    const meter = await load()

    // Target 2 has one document, and target 4 has an empty result (the minimum of 1). That document changes, leaves 2
    // and enters 4.
    meter.noteListenFrames(
      [[targetChange('ADD', 2, 4), documentChange('users/u1', 2), targetChange('CURRENT', 2, 4)]],
      DB,
    )
    meter.noteListenFrames([[documentLeft('users/u1', [2], [4])]], DB)

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { users: { listen: 3 }, [DATABASE_LEVEL]: { listen: 1 } } })
    expect(session?.liveUpdates).toEqual({ [DB]: 2 })
  })

  it('[choice not measured] documentRemove is 0: the response does not say whether the document changed or was deleted', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 3, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[documentGone('documentRemove', 'users/d01', 2)]], DB)

    const session = await stored(meter)

    expect(listenReads(session)).toBe(3)
    expect(session?.liveUpdates).toEqual({})
  })

  it('counts a document that left a target whose ADD was not seen; that target is open', async () => {
    const meter = await load()

    meter.noteListenFrames([[documentLeft('users/u1', [8])]], DB)

    const session = await stored(meter)

    expect(listenReads(session)).toBe(1)
    expect(session?.watching).toEqual({ [DB]: 1 })
  })

  it('[choice not measured] a documentChange on several targets counts once per target', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2, 4), documentChange('users/u1', 2, 4)]], DB)

    expect(listenReads(await stored(meter))).toBe(2)
  })

  it('counts the documents of a target whose ADD was not seen (the extension attached midway)', async () => {
    const meter = await load()

    meter.noteListenFrames([[documentChange('users/u1', 8)]], DB)

    const session = await stored(meter)

    expect(listenReads(session)).toBe(1)
    expect(session?.watching).toEqual({ [DB]: 1 })
  })

  it('the collection is the parent path of the document, subcollections included', async () => {
    const meter = await load()

    meter.noteListenFrames([[documentChange('users/u1/orders/o1', 2), documentChange('users/u1', 2)]], DB)

    expect((await stored(meter))?.counts[DB]).toEqual({ 'users/u1/orders': { listen: 1 }, users: { listen: 1 } })
  })

  it('the document name decides the database, so it counts even when the stream is unknown. A CURRENT without documents, however, has nowhere to be recorded', async () => {
    const meter = await load()

    meter.noteListenFrames(
      [[targetChange('ADD', 2), documentChange('users/u1', 2), targetChange('ADD', 4), targetChange('CURRENT', 2, 4)]],
      null,
    )

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { users: { listen: 1 } } })
    expect(session?.watching).toEqual({})
  })

  it('treats a malformed stream database as unknown', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), targetChange('CURRENT', 2)]], 'projects/p/databases/(default)/x')

    expect(await stored(meter)).toBeNull()
  })

  it('does not throw on odd frames', async () => {
    const meter = await load()

    expect(() =>
      meter.noteListenFrames(
        [
          null,
          'frame',
          [
            null,
            [1],
            [1, 'noop'],
            [1, [null]],
            [1, [{ targetChange: null }]],
            [1, [{ targetChange: { targetChangeType: 'ADD', targetIds: 'x' } }]],
            [1, [{ documentChange: null }]],
            [1, [{ documentChange: { document: { name: 42 }, targetIds: [2.5, '2'] } }]],
          ],
        ] as unknown[],
        DB,
      ),
    ).not.toThrow()
    expect(await stored(meter)).toBeNull()
  })
})

describe('Listen: runs the real captures through saveData', () => {
  // In all five capture bundles (2026-08-24, saveData.realCapture.test.ts) each documentChange had one target, and
  // there was no CURRENT without documents. So the listen count = the number of documentChanges in the raw text minus
  // the ones that came again between RESET and CURRENT. bigcoll is 230 minus the 60 × 2 after RESET, which gives 110
  // (50 + 60); single 3 → 2, sparse 20 → 10, idshapes 33 → 22; types has no RESET and stays at 88.
  it.each([
    ['types', 'types', 88, 88],
    ['bigcoll', 'bigcoll', 230, 110],
    ['single', 'test', 3, 2],
    ['sparse', 'sparse', 20, 10],
    ['idshapes', 'idshapes', 33, 22],
  ])('%s → %s: of %i documentChanges, counts %i', async (fixtureName, collection, documentChanges, expected) => {
    const fixture: { chunks: string[] } = JSON.parse(fixtureText(`listen-channel/${fixtureName}.json`))
    const meter = await load()

    for (const chunk of fixture.chunks) {
      meter.saveFirestoreData(
        { firestoreStreamId: 'stream-1', firestoreChunkedText: chunk, firestoreStreamDatabase: DB },
        null as any,
      )
    }

    const session = await stored(meter)

    expect(fixture.chunks.join('').split('"documentChange"').length - 1).toBe(documentChanges)
    // None of these five bundles has a document that left the result. leave, below, has those.
    expect(fixture.chunks.join('')).not.toMatch(/removedTargetIds|documentDelete|documentRemove/)
    expect(session?.counts).toEqual({ [DB]: { [collection]: { listen: expected } } })
    expect(session?.liveUpdates).toEqual({})
  })

  // Measured 2026-12-11 (leave.json): in the Panel view, on a result held by the console filter state == "in" (target
  // 1012), d was changed and stayed, b was changed and left, and c was deleted. Repeating the same sequence 50 at a
  // time gave a `read_ops_count` of 50, 50 and 0 (header comment of readMeter.ts, "Documents missing from the result").
  it('leave: a document that changed and stayed is 1, one that changed and left (removedTargetIds) is 1, a deleted one (documentDelete) is 0', async () => {
    const fixture: { chunks: string[] } = JSON.parse(fixtureText('listen-channel/leave.json'))
    const meter = await load()
    const events = [
      fixture.chunks.findIndex((chunk) => chunk.includes('"integerValue": "40"')),
      fixture.chunks.findIndex((chunk) => chunk.includes('"stringValue": "out"')),
      fixture.chunks.findIndex((chunk) => chunk.includes('"documentDelete"')),
    ]
    const reads: number[] = []

    for (const [index, chunk] of fixture.chunks.entries()) {
      if (events.includes(index)) reads.push(listenReads(await stored(meter)))

      meter.saveFirestoreData(
        { firestoreStreamId: 'stream-1', firestoreChunkedText: chunk, firestoreStreamDatabase: DB },
        null as any,
      )
    }

    const session = await stored(meter)

    reads.push(listenReads(session))

    expect(fixture.chunks.join('')).not.toContain('documentRemove')
    // The first result is 1002 4 + 1004 1 + 1006 1 + 1008 4 + 1012 4 = 14, plus the minimum of 1 for 1010, which became
    // CURRENT without documents. After that +1, +1, +0.
    expect(reads).toEqual([15, 16, 17, 17])
    expect(session?.counts).toEqual({ [DB]: { fx_leave_probe: { listen: 16 }, [DATABASE_LEVEL]: { listen: 1 } } })
    expect(session?.liveUpdates).toEqual({ [DB]: 2 })
    // The targets (1010 and 1012) keep running after documents leave or are deleted.
    expect(session?.watching).toEqual({ [DB]: 2 })
  })

  it('counts a message without firestoreStreamDatabase (the old shape) by the document name', async () => {
    const meter = await load()
    const chunk = `1\n${JSON.stringify([targetChange('ADD', 2), documentChange('users/u1', 2)])}`

    meter.saveFirestoreData({ firestoreStreamId: 's', firestoreChunkedText: chunk }, null as any)
    meter.saveFirestoreData(
      { firestoreStreamId: 's2', firestoreChunkedText: chunk, firestoreStreamDatabase: 42 },
      null as any,
    )

    expect((await stored(meter))?.counts).toEqual({ [DB]: { users: { listen: 2 } } })
  })
})

describe('document ID list: 1 per returned document, and 1 for an empty list', () => {
  function listMessage(ids: string[], over: { append?: boolean; nextPageToken?: string } = {}) {
    return {
      firestoreListCollection: `${ROOT}/users`,
      firestoreListText: JSON.stringify({
        documents: ids.map((id) => ({ name: `${ROOT}/users/${id}` })),
        ...(over.nextPageToken ? { nextPageToken: over.nextPageToken } : {}),
      }),
      firestoreListAppend: over.append === true,
    }
  }

  it('counts every response documentList receives, the next pages included', async () => {
    const meter = await load()

    meter.saveFirestoreDocumentList(listMessage(['a', 'b', 'c'], { nextPageToken: 'next' }), null as any)
    meter.saveFirestoreDocumentList(listMessage(['d', 'e'], { append: true }), null as any)

    expect((await stored(meter))?.counts).toEqual({ [DB]: { users: { document_list: 5 } } })
  })

  it('an empty collection (`{}`) is 1', async () => {
    const meter = await load()

    meter.saveFirestoreDocumentList(
      { firestoreListCollection: `${ROOT}/users`, firestoreListText: '{}', firestoreListAppend: false },
      null as any,
    )

    expect((await stored(meter))?.counts).toEqual({ [DB]: { users: { document_list: 1 } } })
  })

  it('does not count a response that could not be read', async () => {
    const meter = await load()

    meter.saveFirestoreDocumentList(
      { firestoreListCollection: `${ROOT}/users`, firestoreListText: '[]', firestoreListAppend: false },
      null as any,
    )

    expect(await stored(meter)).toBeNull()
  })

  it('keeps a subcollection path as is, and drops a malformed name', async () => {
    const meter = await load()

    meter.noteDocumentList(`${ROOT}/users/u1/orders`, 2)
    meter.noteDocumentList('projects/x/documents/users', 2)
    meter.noteDocumentList(`${ROOT}/users`, Number.NaN)

    expect((await stored(meter))?.counts).toEqual({
      [DB]: { 'users/u1/orders': { document_list: 2 }, users: { document_list: 1 } },
    })
  })
})

describe('Enterprise query editor: read units are exactly the value the response states', () => {
  const NATIVE_DB = `${PROJECT_ROOT}/enerprise-mode`

  function capture(name: string, part: 'request' | 'response'): string {
    return fixtureText(`execute-pipeline/${name}.${part}.json`)
  }

  it.each([
    ['native-fx-types', 1],
    ['native-fx-paging-two-chunks', 3],
    ['mongo-fx-bson', 1],
    ['native-aggregate', 1],
  ])('fixture %s → %i', async (name, units) => {
    const meter = await load()

    expect(meter.readPipelineReadUnits(capture(name, 'response'))).toBe(units)
  })

  it('a successful run goes to pipeline at the database level and to the read units slot of the minute record, and is not added to document reads', async () => {
    const meter = await load()

    meter.saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: NATIVE_DB,
        firestorePipelineStatus: 200,
        firestorePipelineRequest: capture('native-fx-paging-two-chunks', 'request'),
        firestorePipelineText: capture('native-fx-paging-two-chunks', 'response'),
      },
      null as any,
    )

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [NATIVE_DB]: { [DATABASE_LEVEL]: { pipeline: 3 } } })
    expect(session?.timeline).toEqual({ [NATIVE_DB]: [[minuteOf(T0), 0, 3, 0, 0]] })
    expect(session?.lastDatabase).toBe(NATIVE_DB)
  })

  it('does not count a failed run or a run without a response', async () => {
    const meter = await load()

    meter.saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: NATIVE_DB,
        firestorePipelineStatus: 400,
        firestorePipelineRequest: null,
        firestorePipelineText: null,
      },
      null as any,
    )
    meter.saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: NATIVE_DB,
        firestorePipelineStatus: 200,
        firestorePipelineRequest: null,
        firestorePipelineText: `[{"results":[]},{"error":{"code":3}}]`,
      },
      null as any,
    )

    expect(await stored(meter)).toBeNull()
  })

  // From the 2026-09-26 review. The console always sends explain (so read units are always there), so the old
  // `includes('read units')` shortcut never applied, and the response went through JSON.parse twice: once for the
  // export and once for the meter. Now both read from the elements of a single parse.
  it('runs JSON.parse on a run response only once: read units are read from the parse that remembers the result', async () => {
    const meter = await load()
    const response = capture('native-fx-paging-two-chunks', 'response')
    const parse = vi.spyOn(JSON, 'parse')

    try {
      meter.saveFirestorePipelineRun(
        {
          firestorePipelineDatabase: NATIVE_DB,
          firestorePipelineStatus: 200,
          firestorePipelineRequest: capture('native-fx-paging-two-chunks', 'request'),
          firestorePipelineText: response,
        },
        null as any,
      )

      expect(parse.mock.calls.filter(([text]) => text === response)).toHaveLength(1)
    } finally {
      parse.mockRestore()
    }

    expect((await stored(meter))?.counts).toEqual({ [NATIVE_DB]: { [DATABASE_LEVEL]: { pipeline: 3 } } })
  })

  it('looks only at explainStats, even when a result value contains the same text', async () => {
    const meter = await load()
    const text = JSON.stringify([{ results: [{ fields: { note: { stringValue: 'read units: 999' } } }] }])

    expect(meter.readPipelineReadUnits(text)).toBeNull()
  })

  it('reads thousands separators, and adds up several elements', async () => {
    const meter = await load()
    const explain = (units: string) => ({
      explainStats: { data: { value: `Execution:\n results returned: 1\n\nBilling:\n read units: ${units}\n` } },
    })

    expect(meter.readPipelineReadUnits(JSON.stringify([explain('1,234')]))).toBe(1234)
    expect(meter.readPipelineReadUnits(JSON.stringify([explain('2'), explain('5')]))).toBe(7)
    expect(meter.readPipelineReadUnits('not json read units: 3')).toBeNull()
  })

  // 2026-12-14: the console moved the editor's run to another request (`StreamPipelineRows`; isPipelineRowsReq of the
  // interceptor). The explain text is the same text as before and comes in `explainStats.data.value` of each chunk, so
  // read units are read the same way. The fixtures were captured that day (stream-pipeline-rows/).
  describe('the new run request (StreamPipelineRows)', () => {
    function rowsRun(name: string) {
      return {
        firestorePipelineDatabase: NATIVE_DB,
        firestorePipelineStatus: 200,
        firestorePipelineRequest: JSON.parse(fixtureText('stream-pipeline-rows/native-fx-types.request.json')).variables
          .structuredPipeline,
        firestorePipelineText: fixtureText(`stream-pipeline-rows/${name}.response.json`),
        firestorePipelineRows: true,
      }
    }

    it.each([
      ['native-fx-types', 1],
      ['native-fx-paging-out-of-order', 3],
      ['native-cells', 174],
      ['native-aggregate', 1],
    ])('for the successful run %s, counts %i read units', async (name, units) => {
      const meter = await load()

      meter.saveFirestorePipelineRun(rowsRun(name), null as any)

      expect((await stored(meter))?.counts).toEqual({ [NATIVE_DB]: { [DATABASE_LEVEL]: { pipeline: units } } })
    })

    it('a run with 0 rows is the 0 that the response states', async () => {
      const meter = await load()

      meter.saveFirestorePipelineRun(rowsRun('native-empty'), null as any)

      expect((await stored(meter))?.counts?.[NATIVE_DB]?.[DATABASE_LEVEL]?.pipeline ?? 0).toBe(0)
    })

    it('does not count an error that came with a 200 (a real one, with read units in its body), because the run failed, just like a failure of the old request', async () => {
      const meter = await load()

      expect(fixtureText('stream-pipeline-rows/native-failed.response.json')).toContain('read units: 1')

      meter.saveFirestorePipelineRun(rowsRun('native-failed'), null as any)

      expect(await stored(meter)).toBeNull()
    })

    it('runs JSON.parse on the raw response only once', async () => {
      const meter = await load()
      const run = rowsRun('native-fx-paging-out-of-order')
      const parse = vi.spyOn(JSON, 'parse')

      try {
        meter.saveFirestorePipelineRun(run, null as any)

        expect(parse.mock.calls.filter(([text]) => text === run.firestorePipelineText)).toHaveLength(1)
      } finally {
        parse.mockRestore()
      }
    })
  })
})

describe('runQuery of the query builder: exactly the billed read count stated in explainMetrics of the response', () => {
  // Measured 2026-10-20: the query builder fetches the same query through Listen (a limit 50 target) and through
  // `:runQuery` (the limit as is, `explainOptions.analyze`). On the server these are two queries, so **both** are
  // billed: `read_ops_count` for a newly opened tab was 170 all three times = Listen 50 + runQuery 66 + 22 IDs of the
  // root list + 32 kinds. So the first 50 rows are not subtracted. 'Run query' sent only runQuery again, and the metric
  // was 66. The count of a runQuery is `explainMetrics.executionStats.readOperations` in the last element of the
  // response, which is 66 in the fixture (bigcoll, 66 rows). For an empty result the response stated 1
  // (`min_query_cost`) and the metric was 0. Here we follow the server's billed value.
  const RUN_QUERY_FIXTURE: { listenChunks: string[]; runQuery: Array<{ text: string }> } = JSON.parse(
    fixtureText('run-query/bigcoll.json'),
  )
  const QUERY_VIEW = 'https://console.firebase.google.com/project/firexport-test/firestore/databases/-default-/data'

  function setConsoleUrl(url: string) {
    ;(window as unknown as { happyDOM: { setURL: (next: string) => void } }).happyDOM.setURL(url)
  }

  function found(path: string) {
    return {
      document: {
        name: `${ROOT}/${path}`,
        fields: { n: { integerValue: '1' } },
        createTime: '2026-10-20T00:00:00.000000Z',
        updateTime: '2026-10-20T00:00:00.000000Z',
      },
      readTime: '2026-10-20T01:00:00.000000Z',
    }
  }

  /** The shape of the last element of the response. This one element comes even without documents (an empty result). */
  function explained(readOperations: unknown, element: object = { readTime: '2026-10-20T01:00:00.000000Z' }) {
    return { ...element, explainMetrics: { executionStats: { resultsReturned: '0', readOperations } } }
  }

  function runQuery(meter: Meter, elements: unknown[] | string) {
    meter.saveFirestoreRunQuery(
      { firestoreRunQueryText: typeof elements === 'string' ? elements : JSON.stringify(elements) },
      null as any,
    )
  }

  afterEach(() => {
    setConsoleUrl('about:blank')
  })

  it('real capture bigcoll LIMIT 100: Listen 50 + runQuery 66 = 116. Does not subtract the first 50 rows that came both ways', async () => {
    const meter = await load()

    for (const chunk of RUN_QUERY_FIXTURE.listenChunks) {
      meter.saveFirestoreData(
        { firestoreStreamId: 'stream-1', firestoreChunkedText: chunk, firestoreStreamDatabase: DB },
        null as any,
      )
    }

    runQuery(meter, RUN_QUERY_FIXTURE.runQuery[0]?.text ?? '')

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { bigcoll: { listen: 50, run_query: 66 } } })
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 116, 0, 0, 0]] })
    // runQuery is not a real-time query, so it goes neither into the reads for changes made while watching nor into the
    // number of open targets.
    expect(session?.liveUpdates).toEqual({})
    expect(session?.watching).toEqual({ [DB]: 1 })
  })

  it("pressing 'Run query' again brings only runQuery again, and counts that much again", async () => {
    const meter = await load()
    const text = RUN_QUERY_FIXTURE.runQuery[0]?.text ?? ''

    runQuery(meter, text)
    runQuery(meter, text)

    expect((await stored(meter))?.counts).toEqual({ [DB]: { bigcoll: { run_query: 132 } } })
  })

  it('when readOperations is larger than the number of documents, the rest also goes to that collection; the total is readOperations', async () => {
    const meter = await load()

    runQuery(meter, [found('bigcoll/a'), explained('5', found('bigcoll/b'))])

    expect((await stored(meter))?.counts).toEqual({ [DB]: { bigcoll: { run_query: 5 } } })
  })

  it('when readOperations is smaller than the number of documents, counts only up to it, never more than the server stated', async () => {
    const meter = await load()

    runQuery(meter, [found('bigcoll/a'), found('bigcoll/b'), explained('2', found('bigcoll/c'))])

    expect((await stored(meter))?.counts).toEqual({ [DB]: { bigcoll: { run_query: 2 } } })
  })

  it('collection group query: each document goes to its own collection, and the rest to the database level', async () => {
    const meter = await load()

    runQuery(meter, [found('users/u1/orders/o1'), explained('3', found('users/u2/orders/o2'))])

    expect((await stored(meter))?.counts).toEqual({
      [DB]: {
        'users/u1/orders': { run_query: 1 },
        'users/u2/orders': { run_query: 1 },
        [DATABASE_LEVEL]: { run_query: 1 },
      },
    })
  })

  it('an empty result puts the minimum of 1 stated by the response at the level of the database in the console URL, because the response names no database', async () => {
    const meter = await load()

    setConsoleUrl(`${QUERY_VIEW}/~2Fbigcoll?view=query-view`)
    runQuery(meter, [explained('1')])
    setConsoleUrl(
      'https://console.firebase.google.com/u/1/project/firexport-test/firestore/databases/named-db/data?view=query-view',
    )
    runQuery(meter, [explained('1')])

    expect((await stored(meter))?.counts).toEqual({
      [DB]: { [DATABASE_LEVEL]: { run_query: 1 } },
      [OTHER_DB]: { [DATABASE_LEVEL]: { run_query: 1 } },
    })
  })

  it('an empty result has nowhere to be recorded when the URL does not name a database; when there are documents, the URL is not used', async () => {
    const meter = await load()

    setConsoleUrl('https://console.firebase.google.com/project/firexport-test/overview')
    runQuery(meter, [explained('1')])

    expect(await stored(meter)).toBeNull()

    runQuery(meter, [explained('1', found('bigcoll/a'))])

    expect((await stored(meter))?.counts).toEqual({ [DB]: { bigcoll: { run_query: 1 } } })
  })

  it('without explainMetrics it follows the billing rules: 1 per returned document, and 1 for an empty result', async () => {
    const meter = await load()

    setConsoleUrl(`${QUERY_VIEW}?view=query-view`)
    runQuery(meter, [found('bigcoll/a'), found('bigcoll/b'), found('bigcoll/c')])
    runQuery(meter, [{ readTime: '2026-10-20T01:00:00.000000Z' }])
    runQuery(meter, [found('bigcoll/d'), explained('not a number', found('bigcoll/e'))])

    expect((await stored(meter))?.counts).toEqual({
      [DB]: { bigcoll: { run_query: 5 }, [DATABASE_LEVEL]: { run_query: 1 } },
    })
  })

  it('reads readOperations only from explainMetrics: an int64 string or a number, added up over several elements, null when malformed', async () => {
    const meter = await load()
    const fixture = JSON.parse(RUN_QUERY_FIXTURE.runQuery[0]?.text ?? '[]')

    expect(meter.readOperationsOf(fixture)).toBe(66)
    expect(meter.readOperationsOf([explained('1,000')])).toBeNull()
    expect(meter.readOperationsOf([explained(7)])).toBe(7)
    expect(meter.readOperationsOf([explained('2'), explained('5')])).toBe(7)

    for (const bad of ['-1', '1e3', '1.5', '', 1.5, -1, null, { value: 3 }, '99999999999999999999']) {
      expect(meter.readOperationsOf([explained(bad)])).toBeNull()
    }

    // A value of a result document that has the same name is not looked at, because it is not the element's
    // explainMetrics.
    expect(
      meter.readOperationsOf([
        { document: { fields: { explainMetrics: { stringValue: 'readOperations: 9' } } } },
        3,
        null,
      ]),
    ).toBeNull()
  })

  it('does not count a response that could not be read: not JSON, not an array, or an empty string', async () => {
    const meter = await load()

    setConsoleUrl(`${QUERY_VIEW}?view=query-view`)
    runQuery(meter, 'not json')
    runQuery(meter, '{"readTime":"2026-10-20T01:00:00Z"}')
    runQuery(meter, '')
    meter.saveFirestoreRunQuery({ firestoreRunQueryText: 42 }, null as any)
    meter.saveFirestoreRunQuery(null, null as any)

    expect(await stored(meter)).toBeNull()
  })

  it('does not throw when decoding the URL throws: the meter must not stop the caching', async () => {
    const meter = await load()

    setConsoleUrl('https://console.firebase.google.com/project/%E0%A4%A/firestore/databases/-default-/data')

    expect(() => runQuery(meter, [explained('1')])).not.toThrow()
    expect(await stored(meter)).toBeNull()
  })
})

describe('the meter message of the interceptor (saveReadMeterRead)', () => {
  it('a collection ID list is 1 per request, at the collection of its document; a `__kind__` query goes to the database level', async () => {
    const meter = await load()

    for (let i = 0; i < 60; i += 1) {
      meter.saveReadMeterRead(
        { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: DB, firestoreMeterCollection: 'bigcoll' },
        null as any,
      )
    }
    meter.saveReadMeterRead(
      { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: DB, firestoreMeterCollection: '' },
      null as any,
    )
    meter.saveReadMeterRead(
      { firestoreMeterRead: 'kind_query', firestoreMeterDatabase: DB, firestoreMeterCollection: '' },
      null as any,
    )

    expect((await stored(meter))?.counts).toEqual({
      [DB]: { bigcoll: { collection_list: 60 }, [DATABASE_LEVEL]: { collection_list: 1, kind_query: 1 } },
    })
  })

  it.each([
    ['null', null],
    ['a string', 'firestoreMeterRead'],
    ['an unknown source', { firestoreMeterRead: 'listen', firestoreMeterDatabase: DB, firestoreMeterCollection: '' }],
    ['not the shape of a database', { firestoreMeterRead: 'kind_query', firestoreMeterDatabase: 'projects/p' }],
    [
      'a collection that is not a string',
      { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: DB, firestoreMeterCollection: 1 },
    ],
    [
      'a collection path that is a document path',
      { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: DB, firestoreMeterCollection: 'a/b' },
    ],
    ['a message for another receiver', { firestoreStreamId: 's', firestoreChunkedText: '1\n[]' }],
  ])('%s → silently does nothing', async (_label, data) => {
    const meter = await load()

    expect(() => meter.saveReadMeterRead(data, null as any)).not.toThrow()
    expect(await stored(meter)).toBeNull()
  })
})

// Console usage, 2026-12-11. For the console's writes and deletes and for the checks before a write, the interceptor
// sends only the count (`firestoreMeterCount`), and the minute record puts it in the slot of its kind:
// `[minute, reads, read units, writes, deletes]`. The counts have the shape measured on 2026-12-11 (`fx_edit_probe`:
// adding a field is batchGet 1 + verify 1 + PATCH 1; deleting a document is 1 for walking the subdocuments + 1 for the
// delete in the Write stream).
describe('Console usage: writes and deletes of the console (saveReadMeterRead)', () => {
  function message(source: string, collection: string, count?: unknown) {
    return {
      firestoreMeterRead: source,
      firestoreMeterDatabase: DB,
      firestoreMeterCollection: collection,
      ...(count === undefined ? {} : { firestoreMeterCount: count }),
    }
  }

  it('a check goes to the read slot, a write to the write slot, a delete to the delete slot, and it is 1 when there is no count', async () => {
    const meter = await load()

    meter.saveReadMeterRead(message('write_check', 'fx_edit_probe', 2), null as any)
    meter.saveReadMeterRead(message('write', 'fx_edit_probe'), null as any)
    meter.saveReadMeterRead(message('write_check', 'fx_edit_probe'), null as any)
    meter.saveReadMeterRead(message('delete', 'fx_edit_probe'), null as any)
    meter.saveReadMeterRead(message('run_query', 'users', 3), null as any)

    const session = await stored(meter)

    expect(session?.counts).toEqual({
      [DB]: { fx_edit_probe: { write_check: 3, write: 1, delete: 1 }, users: { run_query: 3 } },
    })
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 6, 0, 1, 1]] })
  })

  // 2026-12-12: the mask query of the filter card in the Panel view. The interceptor sends only the number of skipped
  // documents plus returned documents (postMaskedRunQueryRead).
  it('panel_filter goes to the read slot with its count, separate from a query builder run (run_query)', async () => {
    const meter = await load()

    meter.saveReadMeterRead(message('panel_filter', 'fx_leave_probe', 102), null as any)
    meter.saveReadMeterRead(message('run_query', 'fx_leave_probe', 3), null as any)

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { fx_leave_probe: { panel_filter: 102, run_query: 3 } } })
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 105, 0, 0, 0]] })
  })

  it.each([
    ['0', 0],
    ['negative', -1],
    ['fractional', 1.5],
    ['a string', '2'],
    ['NaN', Number.NaN],
    ['over the limit (100000)', 100_001],
  ])('silently drops the message when the count is %s', async (_label, count) => {
    const meter = await load()

    expect(() => meter.saveReadMeterRead(message('write', 'users', count), null as any)).not.toThrow()
    expect(await stored(meter)).toBeNull()
  })

  // Firexport's own sources are counted by this tab's code (noteGoogleApiCall). One that comes as a window message is
  // forged.
  it.each(['firexport_read', 'firexport_write', 'firexport_delete', 'pipeline'])(
    'does not accept %s as a message',
    async (source) => {
      const meter = await load()

      meter.saveReadMeterRead(message(source, 'users'), null as any)

      expect(await stored(meter)).toBeNull()
    },
  )
})

// Console usage, 2026-12-11. Firestore calls that Firexport makes with the user's Google account (requestGoogleApi in
// utils/googleApi.ts) are also recorded in this tab's session, by the same billing rules as the console's.
describe('Console usage: Google calls of Firexport (noteGoogleApiCall)', () => {
  const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }

  function read(request: object, result?: unknown, error?: Error) {
    return {
      type: 'firestoreRead' as const,
      data: { target: TARGET, request },
      ...(error ? { error } : { response: { account: 'a', result } }),
    }
  }

  function write(request: object, result?: unknown, error?: Error) {
    return {
      type: 'firestoreWrite' as const,
      data: { target: TARGET, request },
      ...(error ? { error } : { response: { account: 'a', result } }),
    }
  }

  function notFound(): Error {
    return Object.assign(new Error('NOT_FOUND: no users/u9'), { name: 'GoogleApiError', code: 'NOT_FOUND' })
  }

  it('reads: 1 for a document, 1 for a missing document, the returned count for a list (at least 1), 1 for a subcollection list, 0 for database settings', async () => {
    const meter = await load()

    meter.noteGoogleApiCall(read({ op: 'getDocument', path: 'users/u1' }, { name: `${ROOT}/users/u1` }))
    meter.noteGoogleApiCall(read({ op: 'getDocument', path: 'users/u9' }, undefined, notFound()))
    meter.noteGoogleApiCall(
      read(
        { op: 'getDocument', path: 'users/u2' },
        undefined,
        Object.assign(new Error('x'), { code: 'PERMISSION_DENIED' }),
      ),
    )
    meter.noteGoogleApiCall(read({ op: 'listDocuments', collection: 'users' }, { documents: [{}, {}, {}] }))
    meter.noteGoogleApiCall(read({ op: 'listDocuments', collection: 'users/u1/orders' }, {}))
    meter.noteGoogleApiCall(read({ op: 'listCollectionIds', parent: 'users/u1' }, { collectionIds: ['orders'] }))
    meter.noteGoogleApiCall(read({ op: 'listCollectionIds', parent: '' }, { collectionIds: ['users'] }))
    meter.noteGoogleApiCall(read({ op: 'getDatabase' }, { name: DB }))

    const session = await stored(meter)

    expect(session?.counts).toEqual({
      [DB]: {
        users: { firexport_read: 2 + 3 + 1 },
        'users/u1/orders': { firexport_read: 1 },
        [DATABASE_LEVEL]: { firexport_read: 1 },
      },
    })
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 8, 0, 0, 0]] })
  })

  // 2026-12-16, stage 4 of the script runner: the structure scan (schema/scan.ts) carries `usage: 'script'`. It is
  // recorded under the script source by the same billing rules.
  it("a read with usage 'script' (the structure scan) goes to the script source by the same rules, at the same collection", async () => {
    const meter = await load()
    const scan = (request: object, result: unknown) => {
      const call = read(request, result)

      return { ...call, data: { ...call.data, usage: 'script' } }
    }

    meter.noteGoogleApiCall(scan({ op: 'listCollectionIds', parent: '' }, { collectionIds: ['users'] }))
    meter.noteGoogleApiCall(
      scan({ op: 'runQuery', parent: '', structuredQuery: { from: [{ collectionId: 'users' }], limit: 5 } }, [
        { document: { name: `${ROOT}/users/u1` }, readTime: 't' },
        { document: { name: `${ROOT}/users/u2` }, readTime: 't' },
      ]),
    )
    meter.noteGoogleApiCall(
      scan({ op: 'runQuery', parent: '', structuredQuery: { from: [{ collectionId: 'logs' }], limit: 1 } }, [
        { readTime: 't' },
      ]),
    )
    meter.noteGoogleApiCall(scan({ op: 'listCollectionIds', parent: 'users/u1' }, { collectionIds: [] }))

    const session = await stored(meter)

    expect(session?.counts).toEqual({
      [DB]: {
        [DATABASE_LEVEL]: { script: 1 },
        users: { script: 2 + 1 },
        logs: { script: 1 },
      },
    })
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 5, 0, 0, 0]] })
  })

  it('queries: per collection of the returned documents, or 1 at the collection of the query when there are no results. COUNT is 1 per 1000 (at least 1)', async () => {
    const meter = await load()
    const orders = { from: [{ collectionId: 'orders' }] }

    meter.noteGoogleApiCall(
      read({ op: 'runQuery', parent: 'users/u1', structuredQuery: orders }, [
        { document: { name: `${ROOT}/users/u1/orders/o1` }, readTime: 't' },
        { document: { name: `${ROOT}/users/u1/orders/o2` }, readTime: 't' },
        { document: { name: `${OTHER_DB}/documents/users/u1/orders/o3` }, readTime: 't' },
      ]),
    )
    meter.noteGoogleApiCall(
      read({ op: 'runQuery', parent: '', structuredQuery: { from: [{ collectionId: 'users' }] } }, [{ readTime: 't' }]),
    )
    meter.noteGoogleApiCall(
      read(
        { op: 'runQuery', parent: '', structuredQuery: { from: [{ collectionId: 'orders', allDescendants: true }] } },
        [],
      ),
    )
    meter.noteGoogleApiCall(
      read(
        {
          op: 'runAggregationQuery',
          parent: '',
          structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: 'users' }] } },
        },
        [{ result: { aggregateFields: { count: { integerValue: '2500' } } } }],
      ),
    )
    meter.noteGoogleApiCall(
      read(
        {
          op: 'runAggregationQuery',
          parent: '',
          structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: 'users' }] } },
        },
        [],
      ),
    )

    expect((await stored(meter))?.counts).toEqual({
      [DB]: {
        'users/u1/orders': { firexport_read: 2 },
        users: { firexport_read: 1 + 3 + 1 },
        [DATABASE_LEVEL]: { firexport_read: 1 },
      },
    })
  })

  it('writes: a successful commit counts everything (update and transform as writes, delete as a delete, verify as a read), batchWrite counts only the writes that succeeded, and a failure is 0', async () => {
    const meter = await load()

    meter.noteGoogleApiCall(
      write(
        {
          op: 'commit',
          writes: [
            { update: { name: `${ROOT}/users/u1`, fields: {} } },
            { transform: { document: `${ROOT}/users/u2`, fieldTransforms: [] } },
            { delete: `${ROOT}/users/u3` },
            { verify: `${ROOT}/users/u4` },
            { update: { name: `${OTHER_DB}/documents/users/u5`, fields: {} } },
          ],
        },
        { commitTime: 't' },
      ),
    )
    meter.noteGoogleApiCall(
      write(
        {
          op: 'batchWrite',
          writes: [
            { update: { name: `${ROOT}/logs/l1`, fields: {} } },
            { update: { name: `${ROOT}/logs/l2`, fields: {} } },
            { delete: `${ROOT}/logs/l3` },
          ],
        },
        { status: [{}, { code: 6 }, { code: 0 }] },
      ),
    )
    meter.noteGoogleApiCall(
      write(
        { op: 'commit', writes: [{ update: { name: `${ROOT}/users/u6`, fields: {} } }] },
        undefined,
        new Error('ABORTED'),
      ),
    )

    const session = await stored(meter)

    expect(session?.counts).toEqual({
      [DB]: {
        users: { firexport_write: 2, firexport_delete: 1, firexport_read: 1 },
        logs: { firexport_write: 1, firexport_delete: 1 },
      },
    })
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 1, 0, 3, 2]] })
  })

  it.each([
    [
      'an Authentication call',
      {
        type: 'authUsersWrite',
        data: { target: { projectId: 'p' }, request: { op: 'batchCreate', users: [] } },
        response: {},
      },
    ],
    [
      'not the shape of a database',
      {
        type: 'firestoreRead',
        data: { target: { projectId: 'a/b', databaseId: 'c' }, request: { op: 'getDocument', path: 'u/1' } },
        response: { result: {} },
      },
    ],
    ['no op', { type: 'firestoreRead', data: { target: TARGET, request: {} }, response: { result: {} } }],
    ['no data', { type: 'firestoreWrite', data: null, response: { result: {} } }],
  ])('%s → does not count and does not throw', async (_label, call) => {
    const meter = await load()

    expect(() => meter.noteGoogleApiCall(call as any)).not.toThrow()
    expect(await stored(meter)).toBeNull()
  })

  it('after startReadMeter, answers of requestGoogleApi are counted as they are, including the NOT_FOUND of a call that failed and threw', async () => {
    const meter = await load()
    const { requestGoogleApi } = await import('../utils/googleApi')

    meter.startReadMeter()

    // INFO: The types of fakeBrowser make the response of sendMessage void. The real shape of the response is the
    // `{ data, error }` of messageHandler.
    vi.spyOn(fakeBrowser.runtime, 'sendMessage')
      .mockResolvedValueOnce({ data: { account: 'a', result: { documents: [{}, {}] } } } as any)
      .mockResolvedValueOnce({
        data: null,
        error: { name: 'GoogleApiError', message: 'NOT_FOUND: no users/u9' },
      } as any)

    await requestGoogleApi('firestoreRead', { target: TARGET, request: { op: 'listDocuments', collection: 'users' } })
    await expect(
      requestGoogleApi('firestoreRead', { target: TARGET, request: { op: 'getDocument', path: 'users/u9' } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })

    expect((await stored(meter))?.counts).toEqual({ [DB]: { users: { firexport_read: 3 } } })
  })
})

// 2026-12-16, stage 3 of the script runner. Firestore REST calls made by the user's code are recorded at the database
// level, exactly as the run counted them (jsQuery/counts.ts).
describe('Console usage: scripts (noteJsQueryRequest)', () => {
  it('records reads, writes and deletes in the slot of their kind, at the database level', async () => {
    const meter = await load()

    meter.noteJsQueryRequest(
      { projectId: 'firexport-test', databaseId: '(default)' },
      { reads: 7, readUnits: 0, writes: 0, deletes: 0 },
    )
    meter.noteJsQueryRequest(
      { projectId: 'firexport-test', databaseId: '(default)' },
      { reads: 0, readUnits: 0, writes: 2, deletes: 3 },
    )

    const session = await stored(meter)

    expect(session?.counts).toEqual({
      [DB]: { [DATABASE_LEVEL]: { script: 7, script_write: 2, script_delete: 3 } },
    })
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 7, 0, 2, 3]] })
    expect(session?.lastDatabase).toBe(DB)
  })

  // Query explain, 2026-12-19. The read units of a pipeline go to a different slot from document reads. They are the
  // same kind as a query editor run (`pipeline`).
  it('records read units under their own source (script_units) and in the read units slot', async () => {
    const meter = await load()

    meter.noteJsQueryRequest(
      { projectId: 'firexport-test', databaseId: '(default)' },
      { reads: 2, readUnits: 41, writes: 0, deletes: 0 },
    )

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { [DATABASE_LEVEL]: { script: 2, script_units: 41 } } })
    expect(session?.timeline).toEqual({ [DB]: [[minuteOf(T0), 2, 41, 0, 0]] })
  })

  it('writes nothing when there is no count, or when the database is malformed', async () => {
    const meter = await load()

    meter.noteJsQueryRequest(
      { projectId: 'firexport-test', databaseId: '(default)' },
      { reads: 0, readUnits: 0, writes: 0, deletes: 0 },
    )
    meter.noteJsQueryRequest(
      { projectId: 'a/b', databaseId: '(default)' },
      { reads: 3, readUnits: 0, writes: 0, deletes: 0 },
    )

    expect(await stored(meter)).toBeNull()
  })

  // Like Firexport's own sources, these are counted by this tab's code. One that comes as a window message is forged.
  it.each(['script', 'script_units', 'script_write', 'script_delete'])(
    'does not accept %s as a message',
    async (source) => {
      const meter = await load()

      meter.saveReadMeterRead(
        { firestoreMeterRead: source, firestoreMeterDatabase: DB, firestoreMeterCollection: 'users' },
        null as any,
      )

      expect(await stored(meter)).toBeNull()
    },
  )
})

// From the 2026-09-26 review. A collection path is user data, so names like `constructor` and `toString` do come; the
// only ones Firestore refuses are `__.*__`. While the map of the counting side was `{}`, such a name returned the
// inherited function, the count was attached to that and was lost on saving. And `__proto__` in a forged message
// modified Object.prototype (every new collection after that started from an inflated count).
describe('collection names: the names of Object.prototype are collections too', () => {
  afterEach(() => {
    for (const key of ['listen', 'collection_list', 'document_list']) {
      delete (Object.prototype as Record<string, unknown>)[key]
      delete (Object as unknown as Record<string, unknown>)[key]
    }
  })

  it.each(['constructor', 'toString', 'hasOwnProperty', 'valueOf'])(
    'stores the reads of the %s collection and includes them in the total',
    async (name) => {
      const meter = await load()

      meter.noteListenFrames([[documentChange(`${name}/d1`, 2), documentChange(`${name}/d2`, 2)]], DB)
      meter.saveReadMeterRead(
        { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: DB, firestoreMeterCollection: name },
        null as any,
      )
      meter.noteDocumentList(`${ROOT}/${name}`, 3)

      const session = await stored(meter)
      const byCollection = session?.counts[DB] ?? {}

      expect(Object.hasOwn(byCollection, name)).toBe(true)
      expect(byCollection[name]).toEqual({ listen: 2, collection_list: 1, document_list: 3 })
      expect(listenReads(session)).toBe(2)
      expect((Object as unknown as Record<string, unknown>).listen).toBeUndefined()
    },
  )

  it('does not count a forged `__proto__` collection and does not touch Object.prototype', async () => {
    const meter = await load()

    for (const collection of ['__proto__', 'users/u1/__proto__', '__name__']) {
      meter.saveReadMeterRead(
        { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: DB, firestoreMeterCollection: collection },
        null as any,
      )
    }

    expect(({} as Record<string, unknown>).collection_list).toBeUndefined()
    expect(await stored(meter)).toBeNull()

    // A real read that comes next starts from 1.
    meter.saveReadMeterRead(
      { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: DB, firestoreMeterCollection: 'users' },
      null as any,
    )

    expect((await stored(meter))?.counts[DB]?.users).toEqual({ collection_list: 1 })
  })

  it('even if Listen carries a `__proto__` path (the real Firestore cannot), records it only as an own property and leaves the prototype alone', async () => {
    const meter = await load()

    meter.noteListenFrames([[documentChange('__proto__/d1', 2)]], DB)

    const byCollection = (await stored(meter))?.counts[DB] ?? {}

    expect(({} as Record<string, unknown>).listen).toBeUndefined()
    expect(Object.hasOwn(byCollection, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(byCollection)).toBeNull()
  })
})

// From the 2026-09-26 review. The size of one session is bounded, because the 10MB of `storage.local` is shared with
// the analytics queue and the export options. What goes over a limit either loses no counts and only folds the
// breakdown more coarsely (collections), or is dropped (databases and name length, which real use does not reach).
describe('session size limits', () => {
  function listCollectionIds(meter: Meter, collection: string, database = DB) {
    meter.saveReadMeterRead(
      { firestoreMeterRead: 'collection_list', firestoreMeterDatabase: database, firestoreMeterCollection: collection },
      null as any,
    )
  }

  it(`${READ_METER_COLLECTION_LIMIT} collection paths per database: a new path over the limit goes to its shape with document IDs folded, and a top-level one to the database level`, async () => {
    const meter = await load()

    for (let i = 0; i < READ_METER_COLLECTION_LIMIT; i += 1) {
      listCollectionIds(meter, `users/u${i}/orders`)
    }

    // After the limit, more rows of the collection group come. Paths that already exist stay as they are.
    listCollectionIds(meter, `users/u${READ_METER_COLLECTION_LIMIT}/orders`)
    listCollectionIds(meter, `users/u${READ_METER_COLLECTION_LIMIT + 1}/orders`)
    listCollectionIds(meter, 'users/u0/orders')
    listCollectionIds(meter, 'brand_new_top_level')
    listCollectionIds(meter, 'x'.repeat(READ_METER_COLLECTION_PATH_LIMIT + 1))

    const byCollection = (await stored(meter))?.counts[DB] ?? {}
    let total = 0

    for (const counts of Object.values(byCollection)) {
      total += counts.collection_list ?? 0
    }

    expect(total).toBe(READ_METER_COLLECTION_LIMIT + 5)
    expect(byCollection['users/*/orders']).toEqual({ collection_list: 2 })
    expect(byCollection['users/u0/orders']).toEqual({ collection_list: 2 })
    expect(byCollection[DATABASE_LEVEL]).toEqual({ collection_list: 2 })
    expect(Object.keys(byCollection)).toHaveLength(READ_METER_COLLECTION_LIMIT + 2)
  })

  it(`${READ_METER_DATABASE_LIMIT} databases per session: drops a new database over the limit and a name that is too long`, async () => {
    const meter = await load()

    for (let i = 0; i <= READ_METER_DATABASE_LIMIT; i += 1) {
      listCollectionIds(meter, 'users', `${PROJECT_ROOT}/db-${i}`)
    }

    listCollectionIds(meter, 'users', `projects/${'p'.repeat(300)}/databases/(default)`)
    listCollectionIds(meter, 'users', `${PROJECT_ROOT}/db-0`)

    const session = await stored(meter)

    expect(Object.keys(session?.counts ?? {})).toHaveLength(READ_METER_DATABASE_LIMIT)
    expect(session?.counts[`${PROJECT_ROOT}/db-${READ_METER_DATABASE_LIMIT}`]).toBeUndefined()
    expect(session?.counts[`${PROJECT_ROOT}/db-0`]?.users).toEqual({ collection_list: 2 })
  })

  it('the databases of the watching count pass the same limit: a stream that only sends ADD without documents cannot grow the session', async () => {
    const meter = await load()

    listCollectionIds(meter, 'users')

    for (let i = 0; i < READ_METER_DATABASE_LIMIT + 10; i += 1) {
      meter.noteListenFrames([[targetChange('ADD', 2)]], `${PROJECT_ROOT}/stream-${i}`)
    }

    meter.noteListenFrames([[targetChange('ADD', 2)]], `projects/${'p'.repeat(300)}/databases/(default)`)

    const session = await stored(meter)

    expect(Object.keys(session?.watching ?? {})).toHaveLength(READ_METER_DATABASE_LIMIT)
    expect(session?.watching[`${PROJECT_ROOT}/stream-0`]).toBe(1)
    expect(session?.watching[`${PROJECT_ROOT}/stream-${READ_METER_DATABASE_LIMIT + 9}`]).toBeUndefined()
  })

  it(`stops writing when the session goes over ${READ_METER_SESSION_BYTE_LIMIT} bytes: what was already written stays, and it logs once`, async () => {
    const meter = await load()

    listCollectionIds(meter, 'users')
    expect((await stored(meter))?.counts[DB]?.users).toEqual({ collection_list: 1 })

    // Goes over 1MB with long paths that a forged message could carry (1,000 characters, within the limit): three
    // databases × 400 collections.
    for (let db = 0; db < 3; db += 1) {
      for (let i = 0; i < 400; i += 1) {
        listCollectionIds(meter, `${'c'.repeat(1000)}${i}`, `${PROJECT_ROOT}/big-${db}`)
      }
    }

    vi.mocked(console.log).mockClear()
    await meter.flushReadMeter()
    await meter.flushReadMeter()

    const key = readMeterKey(meter.currentReadMeterSessionId())
    const raw = (await fakeBrowser.storage.local.get(key))[key]

    expect(toReadMeterSession(raw)?.counts).toEqual({ [DB]: { users: { collection_list: 1 } } })
    expect(JSON.stringify(raw).length).toBeLessThan(READ_METER_SESSION_BYTE_LIMIT)
    expect(vi.mocked(console.log)).toHaveBeenCalledTimes(1)
  })
})

describe('minute records', () => {
  it('one entry per minute, in time order, even when the clock goes back', async () => {
    const meter = await load()

    meter.noteDocumentList(`${ROOT}/users`, 2)
    vi.setSystemTime(T0 + 30_000)
    meter.noteDocumentList(`${ROOT}/users`, 1)
    vi.setSystemTime(T0 + 3 * 60_000)
    meter.notePipelineRun(DB, 4)
    vi.setSystemTime(T0 + 60_000)
    meter.noteDocumentList(`${ROOT}/users`, 5)

    expect((await stored(meter))?.timeline).toEqual({
      [DB]: [
        [T0, 3, 0, 0, 0],
        [T0 + 60_000, 5, 0, 0, 0],
        [T0 + 3 * 60_000, 0, 4, 0, 0],
      ],
    })
  })

  // Changed by the 2026-09-26 review. The oldest minutes over the limit used to be dropped, so for a tab left open all
  // weekend the "last 7 days" and the daily bars kept only the last day. Now the newer half stays as minute entries,
  // and the older part is merged into 15-minute entries. It is 15 minutes because every time zone offset is a multiple
  // of 15 minutes, so an entry never straddles local midnight (the split by date in meter/aggregate.ts stays right as
  // it is).
  it(`up to ${READ_METER_TIMELINE_LIMIT} entries per database: over the limit it does not drop them but merges the older part into 15-minute entries`, async () => {
    const meter = await load()
    const total = READ_METER_TIMELINE_LIMIT + 5

    for (let i = 0; i < total; i += 1) {
      vi.setSystemTime(T0 + i * 60_000)
      meter.noteDocumentList(`${ROOT}/users`, 1)
    }

    const minutes = (await stored(meter))?.timeline[DB] ?? []
    const half = READ_METER_TIMELINE_LIMIT / 2

    // It merged at the 1,441st minute: the oldest 721 minutes became 49 15-minute entries (48 × 15 + 1), and the newer
    // 720 minutes and the 4 after them stay as minute entries.
    expect(minutes).toHaveLength(49 + half + 4)
    expect(minutes.reduce((sum, [, reads]) => sum + reads, 0)).toBe(total)
    expect(minutes.at(0)).toEqual([T0, 15, 0, 0, 0])
    expect(minutes.at(48)).toEqual([T0 + 48 * READ_METER_COARSE_MS, 1, 0, 0, 0])
    expect(minutes.at(49)).toEqual([T0 + 721 * 60_000, 1, 0, 0, 0])
    expect(minutes.at(-1)).toEqual([T0 + (total - 1) * 60_000, 1, 0, 0, 0])

    for (let index = 1; index < minutes.length; index += 1) {
      expect(minutes[index]?.[0]).toBeGreaterThan(minutes[index - 1]?.[0] ?? 0)
    }

    for (const [start] of minutes.slice(0, 49)) {
      expect(start % READ_METER_COARSE_MS).toBe(0)
    }
  })

  it('drops from the oldest entry only when merging into 15-minute entries is not enough; the number of entries never exceeds the limit', async () => {
    const meter = await load()
    // Long enough for a tab that reads every minute to go past 12 hours (minute entries) + 7.5 days (15-minute
    // entries).
    const total = (READ_METER_TIMELINE_LIMIT / 2) * 15 + READ_METER_TIMELINE_LIMIT + 120

    for (let i = 0; i < total; i += 1) {
      vi.setSystemTime(T0 + i * 60_000)
      meter.noteDocumentList(`${ROOT}/users`, 1)
    }

    const minutes = (await stored(meter))?.timeline[DB] ?? []

    expect(minutes.length).toBeLessThanOrEqual(READ_METER_TIMELINE_LIMIT)
    expect(minutes.at(-1)).toEqual([T0 + (total - 1) * 60_000, 1, 0, 0, 0])
    // What was dropped is the 15-minute entries at the front: the first one left is later than T0 and aligned to 15
    // minutes.
    expect(minutes.at(0)?.[0]).toBeGreaterThan(T0)
    expect((minutes.at(0)?.[0] ?? 1) % READ_METER_COARSE_MS).toBe(0)
    expect(minutes.reduce((sum, [, reads]) => sum + reads, 0)).toBeLessThan(total)
  })

  it('lastDatabase is the database counted last', async () => {
    const meter = await load()

    meter.noteDocumentList(`${ROOT}/users`, 1)
    meter.notePipelineRun(OTHER_DB, 1)

    expect((await stored(meter))?.lastDatabase).toBe(OTHER_DB)

    meter.noteDocumentList(`${ROOT}/users`, 1)

    expect((await stored(meter))?.lastDatabase).toBe(DB)
  })
})

describe('writing', () => {
  it('does not write when nothing was counted, not even on flush', async () => {
    const meter = await load()

    await meter.flushReadMeter()

    const all = await fakeBrowser.storage.local.get(null)
    expect(Object.keys(all).filter(isReadMeterKey)).toEqual([])
  })

  it('writes after 1 second of quiet', async () => {
    const meter = await load()
    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    meter.noteDocumentList(`${ROOT}/users`, 1)
    await vi.advanceTimersByTimeAsync(999)
    expect(set).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('does not go past 5 seconds even when reads never stop', async () => {
    const meter = await load()
    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    for (let i = 0; i < 10; i += 1) {
      meter.noteDocumentList(`${ROOT}/users`, 1)
      await vi.advanceTimersByTimeAsync(500)

      if (i < 9) {
        expect(set).not.toHaveBeenCalled()
      }
    }

    // First counted at 0ms, then every 500ms: one write at 5000ms.
    expect(set).toHaveBeenCalledTimes(1)
    const written = set.mock.calls[0]?.[0] as { [key: string]: ReadMeterSession }
    expect(written[readMeterKey(meter.currentReadMeterSessionId())]?.counts[DB]?.users?.document_list).toBe(10)
  })

  it('flush resolves only when the write is done, and the written value passes the shape check of the reading side unchanged', async () => {
    const meter = await load()

    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 2, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[documentChange('users/d01', 2)]], DB)
    meter.noteDocumentList(`${ROOT}/users`, 2)
    meter.notePipelineRun(OTHER_DB, 2)
    vi.setSystemTime(T0 + 90_000)
    await meter.flushReadMeter()

    const key = readMeterKey(meter.currentReadMeterSessionId())
    const raw = (await fakeBrowser.storage.local.get(key))[key]

    expect(raw).toBeDefined()
    expect(toReadMeterSession(raw)).toEqual(raw)
    expect(raw).toMatchObject({
      v: 1,
      id: meter.currentReadMeterSessionId(),
      startedAt: T0,
      updatedAt: T0 + 90_000,
      closedAt: null,
    })
  })

  it('does not throw when the write fails, and the next flush writes again', async () => {
    const meter = await load()

    meter.noteDocumentList(`${ROOT}/users`, 1)
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('Extension context invalidated.'))

    await expect(meter.flushReadMeter()).resolves.toBeUndefined()
    expect(console.log).toHaveBeenCalled()

    expect((await stored(meter))?.counts).toEqual({ [DB]: { users: { document_list: 1 } } })
  })

  it('the session ID has the shape that the background puts into the URL (letters, digits and -, up to 64 characters)', async () => {
    const meter = await load()
    const other = await load()

    expect(meter.currentReadMeterSessionId()).toMatch(/^[A-Za-z0-9-]{1,64}$/)
    expect(other.currentReadMeterSessionId()).not.toBe(meter.currentReadMeterSessionId())
  })
})

describe('startReadMeter', () => {
  function sessionAt(id: string, updatedAt: number): ReadMeterSession {
    return {
      v: 1,
      id,
      startedAt: updatedAt,
      updatedAt,
      closedAt: null,
      lastDatabase: DB,
      counts: { [DB]: { users: { listen: 1 } } },
      liveUpdates: {},
      watching: {},
      timeline: {},
    }
  }

  it('deletes sessions that are old, of an unknown shape or over the count limit (the safety net), and does not touch the key of this session or keys that belong to others', async () => {
    const meter = await load()
    const ownKey = readMeterKey(meter.currentReadMeterSessionId())
    const seeded: { [key: string]: unknown } = {
      [ownKey]: sessionAt(meter.currentReadMeterSessionId(), T0 - READ_METER_RETENTION_MS - 1),
      [readMeterKey('stale')]: sessionAt('stale', T0 - READ_METER_RETENTION_MS - 1),
      [readMeterKey('bad')]: { v: 2 },
      exportOptions: { flattenCsv: true },
    }

    // The limit + 2 healthy sessions. The most recent ones stay, minus one place reserved for this session.
    for (let i = 0; i < READ_METER_SESSION_LIMIT + 2; i += 1) {
      seeded[readMeterKey(`s${i}`)] = sessionAt(`s${i}`, T0 - (i + 1) * 1000)
    }

    await fakeBrowser.storage.local.set(seeded)

    meter.startReadMeter()

    await vi.waitFor(async () => {
      const keys = Object.keys(await fakeBrowser.storage.local.get(null))

      expect(keys).not.toContain(readMeterKey('stale'))
    })

    const keys = Object.keys(await fakeBrowser.storage.local.get(null))
    const others = keys.filter((key) => isReadMeterKey(key) && key !== ownKey)

    expect(keys).toContain(ownKey)
    expect(keys).toContain('exportOptions')
    expect(keys).not.toContain(readMeterKey('bad'))
    expect(others).toHaveLength(READ_METER_SESSION_LIMIT - 1)
    expect(others).toContain(readMeterKey('s0'))
    expect(others).toContain(readMeterKey(`s${READ_METER_SESSION_LIMIT - 2}`))
    expect(others).not.toContain(readMeterKey(`s${READ_METER_SESSION_LIMIT - 1}`))
  })

  // Added by the 2026-09-26 review. The limit used to be 200 sessions. That hardly bounded the size (about 0.6MB) but
  // silently cut off the 30 days of people who often reopen the console. Now the limit is the size (the sum of the JSON
  // lengths of the other sessions). Sizes are added from the newest session on, and from the point where the sum goes
  // over the budget, everything older is deleted.
  it(`deletes the oldest sessions that go over the size budget (${READ_METER_BYTE_BUDGET} bytes) and records that time; this session is not deleted however large it is`, async () => {
    const meter = await load()
    const ownKey = readMeterKey(meter.currentReadMeterSessionId())
    const pad = 'x'.repeat(Math.floor(READ_METER_BYTE_BUDGET / 3.5))
    const big = (id: string, updatedAt: number) => ({ ...sessionAt(id, updatedAt), pad })

    await fakeBrowser.storage.local.set({
      // This session: it stays even though it is larger than the budget.
      [ownKey]: { ...sessionAt(meter.currentReadMeterSessionId(), T0 - 1), pad: pad.repeat(4) },
      [readMeterKey('new')]: big('new', T0 - 1000),
      [readMeterKey('mid')]: big('mid', T0 - 2000),
      [readMeterKey('old')]: big('old', T0 - 3000),
      [readMeterKey('older')]: big('older', T0 - 4000),
      // Small but older. Sizes are added from the newest on, so by then the budget is already exceeded, and it is
      // deleted.
      [readMeterKey('tiny')]: sessionAt('tiny', T0 - 5000),
      exportOptions: { flattenCsv: true },
    })

    meter.startReadMeter()

    await vi.waitFor(async () => {
      expect((await fakeBrowser.storage.local.get(READ_METER_TRIMMED_KEY))[READ_METER_TRIMMED_KEY]).toBe(T0 - 4000)
    })

    const keys = Object.keys(await fakeBrowser.storage.local.get(null))

    expect(keys).toEqual(
      expect.arrayContaining([ownKey, readMeterKey('new'), readMeterKey('mid'), readMeterKey('old'), 'exportOptions']),
    )
    expect(keys).not.toContain(readMeterKey('older'))
    expect(keys).not.toContain(readMeterKey('tiny'))
  })

  it('the trimmed marker keeps the larger of the existing value and the new one, so it does not go back even when two tabs race', async () => {
    const meter = await load()
    const pad = 'x'.repeat(READ_METER_BYTE_BUDGET)

    await fakeBrowser.storage.local.set({
      [readMeterKey('huge')]: { ...sessionAt('huge', T0 - 9000), pad },
      [READ_METER_TRIMMED_KEY]: T0 - 1000,
    })

    meter.startReadMeter()

    await vi.waitFor(async () => {
      expect(Object.keys(await fakeBrowser.storage.local.get(null))).not.toContain(readMeterKey('huge'))
    })

    expect((await fakeBrowser.storage.local.get(READ_METER_TRIMMED_KEY))[READ_METER_TRIMMED_KEY]).toBe(T0 - 1000)
  })

  it('does not write the marker when only the retention period caused the deletion, and deletes a marker older than the retention period', async () => {
    const meter = await load()

    await fakeBrowser.storage.local.set({
      [readMeterKey('stale')]: sessionAt('stale', T0 - READ_METER_RETENTION_MS - 1),
      [readMeterKey('fresh')]: sessionAt('fresh', T0 - 1000),
      [READ_METER_TRIMMED_KEY]: T0 - READ_METER_RETENTION_MS - 1,
    })

    meter.startReadMeter()

    await vi.waitFor(async () => {
      expect(Object.keys(await fakeBrowser.storage.local.get(null))).not.toContain(readMeterKey('stale'))
    })

    const keys = Object.keys(await fakeBrowser.storage.local.get(null))

    expect(keys).toContain(readMeterKey('fresh'))
    expect(keys).not.toContain(READ_METER_TRIMMED_KEY)
  })

  it('runs once even when called twice', async () => {
    const meter = await load()
    const get = vi.spyOn(fakeBrowser.storage.local, 'get')
    const addEventListener = vi.spyOn(window, 'addEventListener')

    meter.startReadMeter()
    meter.startReadMeter()

    expect(get).toHaveBeenCalledTimes(1)
    expect(addEventListener.mock.calls.filter(([type]) => type === 'pagehide')).toHaveLength(1)
  })

  it('pagehide: records the closing time and writes right away. Clears it on return from the bfcache', async () => {
    const meter = await load()
    const key = readMeterKey(meter.currentReadMeterSessionId())

    meter.startReadMeter()
    meter.noteDocumentList(`${ROOT}/users`, 1)
    vi.setSystemTime(T0 + 10_000)
    window.dispatchEvent(new Event('pagehide'))

    // Time is not advanced, so this also shows that it was not the debounce (1 second) that wrote.
    await vi.advanceTimersByTimeAsync(0)

    expect(((await fakeBrowser.storage.local.get(key))[key] as ReadMeterSession | undefined)?.closedAt).toBe(
      T0 + 10_000,
    )

    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))

    expect((await stored(meter))?.closedAt).toBeNull()
  })

  it('pagehide: does not write when nothing was counted', async () => {
    const meter = await load()
    const key = readMeterKey(meter.currentReadMeterSessionId())

    meter.startReadMeter()
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await fakeBrowser.storage.local.get(key)).toEqual({})
  })

  it('writes without waiting when the tab is hidden', async () => {
    const meter = await load()
    const key = readMeterKey(meter.currentReadMeterSessionId())

    meter.startReadMeter()
    meter.noteDocumentList(`${ROOT}/users`, 1)

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })

    try {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)

      expect((await fakeBrowser.storage.local.get(key))[key]).toBeDefined()
    } finally {
      delete (document as { visibilityState?: unknown }).visibilityState
    }
  })
})

// Since 2026-12-13, on the Free plan the console usage of projects other than the active project is hidden and not
// collected. Changing the active project deletes the stored console usage. What the counting side guarantees (header
// comment of utils/readMeter.ts, "Free: the active project only"): on Free, other projects are neither counted nor
// recorded, and neither is anything while there is no active project; while the access decision is still being read, it
// counts but does not write; when the decision changes, it removes those counts from memory and brings the stored
// session of this tab in line (even if this interleaves with the deleting side, this tab comes last). The real decision
// (plan/projectPlan.ts) and its wiring in the entry point are not covered here; the gate is a fake.
describe('Console usage. Free: the active project only (2026-12-13)', () => {
  type Access = ProjectAccess | 'unknown' | null

  const OTHER_PROJECT_DB = 'projects/other-project/databases/(default)'
  const OTHER_ROOT = `${OTHER_PROJECT_DB}/documents`

  /** Free: only the active project (null if there is none) is `free`. */
  const freeIn =
    (active: string | null) =>
    (projectId: string): Access =>
      active === null ? 'unclaimed' : projectId === active ? 'free' : 'locked'

  /** A fake gate: `set` changes the decision and calls the listener (like subscribeProjectPlan). */
  function fakeGate(initial: (projectId: string) => Access) {
    let accessOf = initial
    const listeners = new Set<() => void>()

    return {
      gate: {
        accessOf: (projectId: string) => accessOf(projectId),
        subscribe: (listener: () => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      async set(next: (projectId: string) => Access) {
        accessOf = next

        for (const listener of listeners) {
          listener()
        }

        await vi.advanceTimersByTimeAsync(0)
      },
    }
  }

  /**
   * Once for each of the two projects: Listen (including the watching count and live updates), a document ID list, a
   * write from the interceptor, and a Google call of Firexport.
   */
  function readBoth(meter: Meter) {
    meter.noteListenFrames([[targetChange('ADD', 2), ...docs('users', 2, 2), targetChange('CURRENT', 2)]], DB)
    meter.noteListenFrames([[documentChange('users/d01', 2)]], DB)
    meter.noteDocumentList(`${ROOT}/users`, 3)

    meter.noteListenFrames(
      [
        [
          targetChange('ADD', 4),
          tuple({ documentChange: { document: { name: `${OTHER_ROOT}/logs/l1` }, targetIds: [4] } }),
          targetChange('CURRENT', 4),
        ],
        [tuple({ documentChange: { document: { name: `${OTHER_ROOT}/logs/l1` }, targetIds: [4] } })],
      ],
      OTHER_PROJECT_DB,
    )
    meter.noteDocumentList(`${OTHER_ROOT}/logs`, 7)
    meter.saveReadMeterRead(
      {
        firestoreMeterRead: 'write',
        firestoreMeterDatabase: OTHER_PROJECT_DB,
        firestoreMeterCollection: 'logs',
        firestoreMeterCount: 2,
      },
      null as any,
    )
    meter.noteGoogleApiCall({
      type: 'firestoreRead',
      data: {
        target: { projectId: 'other-project', databaseId: '(default)' },
        request: { op: 'getDocument', path: 'logs/l1' },
      },
      response: { result: { name: `${OTHER_ROOT}/logs/l1` } },
    })
  }

  async function storedRaw(meter: Meter): Promise<ReadMeterSession | undefined> {
    const key = readMeterKey(meter.currentReadMeterSessionId())

    return (await fakeBrowser.storage.local.get(key))[key] as ReadMeterSession | undefined
  }

  it('does not count other projects: counts, live updates, the watching count and the minute records hold only the active project', async () => {
    const meter = await load()
    const { gate } = fakeGate(freeIn('firexport-test'))

    meter.startReadMeter(gate)
    readBoth(meter)

    const session = await stored(meter)

    expect(session?.counts).toEqual({ [DB]: { users: { listen: 3, document_list: 3 } } })
    expect(session?.liveUpdates).toEqual({ [DB]: 1 })
    expect(session?.watching).toEqual({ [DB]: 1 })
    expect(Object.keys(session?.timeline ?? {})).toEqual([DB])
    expect(session?.lastDatabase).toBe(DB)
  })

  it('counts and writes nothing while there is no active project yet', async () => {
    const meter = await load()
    const { gate } = fakeGate(freeIn(null))

    meter.startReadMeter(gate)
    readBoth(meter)
    await meter.flushReadMeter()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(Object.keys(await fakeBrowser.storage.local.get(null)).filter(isReadMeterKey)).toEqual([])
  })

  it('Pro (licensed) and a tab that could not read the decision (unknown) count every project', async () => {
    for (const access of ['licensed', 'unknown'] as const) {
      const meter = await load()
      const { gate } = fakeGate(() => access)

      meter.startReadMeter(gate)
      readBoth(meter)

      expect(Object.keys((await stored(meter))?.counts ?? {}).sort(), access).toEqual([DB, OTHER_PROJECT_DB].sort())
    }
  })

  it('counts but does not write while the decision is being read; when it arrives, removes what belongs to blocked projects and writes the rest', async () => {
    const meter = await load()
    const plan = fakeGate(() => null)

    meter.startReadMeter(plan.gate)
    readBoth(meter)
    await meter.flushReadMeter()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await storedRaw(meter)).toBeUndefined()

    await plan.set(freeIn('firexport-test'))

    const session = await storedRaw(meter)

    expect(session?.counts).toEqual({ [DB]: { users: { listen: 3, document_list: 3 } } })
    expect(Object.keys(session?.timeline ?? {})).toEqual([DB])
  })

  it('writes nothing when the decision arrives and everything is blocked', async () => {
    const meter = await load()
    const plan = fakeGate(() => null)

    meter.startReadMeter(plan.gate)
    readBoth(meter)
    await plan.set(freeIn('third-project'))
    await meter.flushReadMeter()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await storedRaw(meter)).toBeUndefined()
  })

  it('changing the active project removes the counts of the previous project from memory too and deletes this stored session: neither a write that interleaves with the deletion nor switching back revives them', async () => {
    const meter = await load()
    const plan = fakeGate(freeIn('firexport-test'))
    const key = readMeterKey(meter.currentReadMeterSessionId())

    meter.startReadMeter(plan.gate)
    meter.noteDocumentList(`${ROOT}/users`, 5)
    await meter.flushReadMeter()

    // The background deletes (clearReadMeterSessions), and this tab writes before it hears the decision. At this point
    // the deleted data has come back.
    await fakeBrowser.storage.local.remove(key)
    meter.noteDocumentList(`${ROOT}/users`, 1)
    await meter.flushReadMeter()
    expect((await storedRaw(meter))?.counts[DB]?.users?.document_list).toBe(6)

    // On hearing that the decision changed, it removes the counts and deletes the key.
    await plan.set(freeIn('other-project'))
    expect(await storedRaw(meter)).toBeUndefined()

    // After switching back, the earlier 6 are gone; only what was newly counted is there.
    await plan.set(freeIn('firexport-test'))
    meter.noteDocumentList(`${ROOT}/users`, 1)

    expect((await stored(meter))?.counts).toEqual({ [DB]: { users: { document_list: 1 } } })
  })

  it('when a pass ends and the plan becomes Free, keeps only the active project and writes again, with the last database also taken from what is left', async () => {
    const meter = await load()
    const plan = fakeGate(() => 'licensed')

    meter.startReadMeter(plan.gate)
    meter.noteDocumentList(`${ROOT}/users`, 2)
    vi.setSystemTime(T0 + 120_000)
    meter.noteDocumentList(`${OTHER_ROOT}/logs`, 4)
    await meter.flushReadMeter()
    expect((await storedRaw(meter))?.lastDatabase).toBe(OTHER_PROJECT_DB)

    await plan.set(freeIn('firexport-test'))

    const session = await storedRaw(meter)

    expect(session?.counts).toEqual({ [DB]: { users: { document_list: 2 } } })
    expect(Object.keys(session?.timeline ?? {})).toEqual([DB])
    expect(session?.lastDatabase).toBe(DB)
  })

  it('does not write when the decision changes but there is nothing to remove and nothing unwritten', async () => {
    const meter = await load()
    const plan = fakeGate(freeIn('firexport-test'))

    meter.startReadMeter(plan.gate)
    meter.noteDocumentList(`${ROOT}/users`, 1)
    await meter.flushReadMeter()

    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    await plan.set(() => 'licensed')

    expect(set).not.toHaveBeenCalled()
  })
})
